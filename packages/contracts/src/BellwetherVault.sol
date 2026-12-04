// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {IArbitratorV2} from "./interfaces/IArbitratorV2.sol";
import {IArbitrableV2} from "./interfaces/IArbitrableV2.sol";
import {ILegacyDisputeRequest} from "./interfaces/ILegacyDisputeRequest.sol";
import {IEIP3009} from "./interfaces/IEIP3009.sol";
import {IVRFCoordinatorV2Plus} from "./interfaces/IVRFCoordinatorV2Plus.sol";
import {VRFV2PlusClient} from "./libraries/VRFV2PlusClient.sol";

/// @title BellwetherVault (v0)
/// @notice One vault per x402 seller. Buyers pay `price` USDC per call straight into this vault (x402 payTo).
///         Each epoch's revenue is held back. With probability auditBps/10000 (Chainlink VRF), or when a
///         buyer opens a claim, a random sample of k sales goes to a Kleros court. The share ruled liable
///         (liable / decided) is the epoch's harm rate and every buyer in the epoch is refunded that share;
///         the seller receives the rest. Spec: docs/spec/vault-v0.md.
contract BellwetherVault is IArbitrableV2, Ownable2Step, ReentrancyGuardTransient, EIP712 {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;
    using Strings for uint256;
    using Strings for address;

    // =============================================================================================
    // Types
    // =============================================================================================

    struct Config {
        IArbitratorV2 arbitrator;
        bytes arbitratorExtraData;
        bool legacyDisputeRequest;
        IEIP3009 usdc;
        address vrfCoordinator;
        bytes32 vrfKeyHash;
        uint256 vrfSubId;
        address seller;
        address signer;
        string agreementCid;
        string sellerName;
        uint256 price;
        uint64 epochDuration;
        uint64 holdback;
        uint64 disclosureWindow;
        uint16 auditBps;
        uint8 k;
        uint8 spares;
    }

    enum Status {
        None,
        Open,
        Closed,
        InCourt,
        Ruled,
        Settled
    }

    struct Epoch {
        uint64 openedAt;
        uint64 closedAt;
        uint64 holdbackEnd;
        uint64 sampledAt;
        Status status;
        bytes32 responseRoot;
        uint256 revenue;
        uint256 vrfRequestId;
        uint256 word;
        bool audited; // stored lazily (drawSample); use isAudited() / epochView() for the live value
        address claimant;
        uint32 liable;
        uint32 decided;
        uint32 distributeCursor;
        uint256 paidOut;
        // --- additions to the spec struct (see report) ---
        uint64 requestedAt; // last VRF request time (24 h re-request rule)
        bool wordSet; // word == 0 is a valid VRF output, so a flag is needed
        bool released; // seller payout done (guards release() against a second call)
    }

    struct SaleEntry {
        address buyer;
        uint96 amount;
        bytes32 nonce;
    }

    struct SaleRef {
        uint128 epoch;
        uint128 indexPlus1;
    }

    /// @dev One drawn sample slot. Slots [0, primary) are primary, [primary, m) are spares in order.
    struct Slot {
        uint32 saleIndex;
        bool disclosed;
        bool filed;
        uint16 replacedByPlus1; // spare slot that replaced this slot after a ruling 0 (0 = none)
        uint256 disputeId;
        bytes32 responseHash;
        string responseCid;
    }

    /// @dev Packed into one storage word so rule() costs a single SLOAD + SSTORE.
    struct DisputeRef {
        uint64 epoch;
        uint16 slot;
        bool known;
        bool ruled;
        uint8 ruling;
    }

    struct Court {
        uint16 primary; // min(k, n)
        uint16 m; // min(n, k + spares)
        uint16 nextSpare; // next unused spare slot index
    }

    struct CaseData {
        string sellerName;
        string vault;
        string seller;
        string signer;
        string buyer;
        string amount;
        string nonce;
        string epoch;
        string samplePosition;
        string responseRoot;
        string responseHash;
        string responseURI;
        string agreementURI;
        string disclosed;
    }

    struct DisputeInfo {
        uint256 epoch;
        uint256 slot;
        uint256 saleIndex;
        address buyer;
        bytes32 nonce;
        bool primary;
        bool ruled;
        uint256 ruling;
    }

    // =============================================================================================
    // Constants and immutables
    // =============================================================================================

    uint32 public constant CALLBACK_GAS_LIMIT = 100_000;
    uint16 public constant REQUEST_CONFIRMATIONS = 3;
    uint256 public constant VRF_RETRY_AFTER = 24 hours;
    uint256 public constant NUMBER_OF_CHOICES = 2;
    /// @notice After close, the seller may still (re)commit the epoch's root for this long; randomness
    ///         cannot be requested before it ends, so the root is final before the sample can be known.
    uint64 public constant COMMIT_GRACE = 10 minutes;
    /// @notice Upper bound on k + spares (the sampler is O(m²); 32 keeps drawSample far below block gas).
    uint256 public constant MAX_SAMPLE = 32;
    /// @notice Upper bound on holdback, epochDuration and disclosureWindow (uint64 timestamp arithmetic).
    uint64 public constant MAX_PERIOD = 365 days;
    /// @notice v0.1 F8 escape hatch: a drawn sample not finalized this long after sampledAt may be expired.
    uint256 public constant COURT_TIMEOUT = 30 days;
    /// @notice v0.1 F8 escape hatch: a Closed epoch with no word this long after holdbackEnd may be expired.
    uint256 public constant VRF_TIMEOUT = 7 days;
    bytes32 public constant RECEIPT_TYPEHASH =
        keccak256("Receipt(address vault,address buyer,bytes32 nonce,bytes32 responseHash)");

    IArbitratorV2 public immutable arbitrator;
    bool public immutable legacyDisputeRequest;
    IEIP3009 public immutable usdc;
    address public immutable COORDINATOR;
    bytes32 public immutable vrfKeyHash;
    uint256 public immutable vrfSubId;
    address public immutable seller;
    address public immutable signer;
    uint256 public immutable price;
    uint64 public immutable epochDuration;
    uint64 public immutable holdback;
    uint64 public immutable disclosureWindow;
    uint16 public immutable auditBps;
    uint8 public immutable k;
    uint8 public immutable spares;

    /// @dev Set once in the constructor; not `immutable` only because Solidity has no immutable bytes/string.
    bytes public arbitratorExtraData;
    string public agreementCid;
    string public sellerName;

    // =============================================================================================
    // State
    // =============================================================================================

    uint256 public templateId;
    bool public templateLocked;
    bool public templateSet; // v0.1 F2: no dispute may be filed before setTemplateId

    uint256 public currentEpoch;
    mapping(uint256 => Epoch) internal _epochs;
    mapping(uint256 => SaleEntry[]) internal _sales;
    mapping(address => mapping(bytes32 => SaleRef)) public saleOf;
    mapping(uint256 => mapping(address => bool)) public isBuyer;

    mapping(uint256 => uint256) public requestToEpochPlus1;

    mapping(uint256 => Court) public courts;
    mapping(uint256 => Slot[]) internal _slots;
    mapping(uint256 => DisputeRef) public disputes;

    /// @notice USDC accounting: accounted = Σ sales; released = Σ paid to seller; refunded = Σ paid to buyers.
    uint256 public accounted;
    uint256 public released;
    uint256 public refunded;
    mapping(address => uint256) public owed;
    uint256 public totalOwed;

    /// @notice ETH that pays arbitration fees (top-ups + claim bonds − fees paid).
    uint256 public feePool;
    /// @notice Epochs that need court and are not finalized/expired yet (v0.1 F5): counted at openClaim, or
    ///         in the VRF callback when the word shows audited and there is no claim (no gap before drawSample).
    uint256 public courtPending;

    // =============================================================================================
    // Events
    // =============================================================================================

    event EpochOpened(uint256 indexed epoch, uint256 openedAt);
    event Sale(uint256 indexed epoch, uint256 indexed index, address indexed from, bytes32 nonce, uint256 value);
    event ResponsesCommitted(uint256 indexed epoch, bytes32 root);
    event EpochClosed(uint256 indexed epoch, uint256 closedAt, uint256 holdbackEnd, uint256 sales, uint256 revenue);
    event RandomnessRequested(uint256 indexed epoch, uint256 indexed requestId);
    event RandomnessFulfilled(uint256 indexed epoch, uint256 indexed requestId, uint256 word);
    event Audited(uint256 indexed epoch, bool audited);
    event ClaimOpened(uint256 indexed epoch, address indexed claimant, uint256 bond);
    event SampleDrawn(uint256 indexed epoch, uint256[] indices);
    event Disclosed(
        uint256 indexed epoch, uint256 indexed slot, uint256 saleIndex, bytes32 responseHash, string responseCid
    );
    event DisputeFiled(uint256 indexed epoch, uint256 indexed slot, uint256 saleIndex, uint256 indexed disputeId);
    event Finalized(uint256 indexed epoch, uint256 liable, uint256 decided);
    event Refund(uint256 indexed epoch, uint256 indexed index, address indexed buyer, uint256 amount, bool pushed);
    event Distributed(uint256 indexed epoch, uint256 liable, uint256 decided, uint256 paidOut);
    event Released(uint256 indexed epoch, uint256 amount);
    event TemplateIdSet(uint256 templateId);
    event FeesFunded(address indexed from, uint256 amount);
    event FeesWithdrawn(address indexed to, uint256 amount);
    event OwedClaimed(address indexed buyer, uint256 amount);
    event Equivocation(uint256 indexed epoch, address indexed buyer, bytes32 nonce, bytes32 h1, bytes32 h2);
    event Expired(uint256 indexed epoch);
    /// @notice N2-M1: expire() of an epoch nobody claimed, whose VRF word never came (no sample, no court). Buyers
    ///         are refunded in full as with Expired, but no court or claim measured anything: not a harm outcome.
    event Lapsed(uint256 indexed epoch);

    // =============================================================================================
    // Errors
    // =============================================================================================

    error InvalidConfig();
    error InvalidCharset();
    error TemplateLocked();
    error WrongStatus();
    error WrongPrice();
    error ForbiddenPayer();
    error DuplicateSale();
    error TransferMismatch();
    error NotSellerOrSigner();
    error TooEarly();
    error TooLate();
    error AlreadySet();
    error NotCoordinator();
    error WordNotSet();
    error NotBuyer();
    error AlreadyClaimed();
    error WrongBond();
    error NotInCourt();
    error BadSlot();
    error AlreadyFiled();
    error BadSignature();
    error BadProof();
    error NoRoot();
    error InsufficientFees();
    error DuplicateDisputeId();
    error NotArbitrator();
    error UnknownDispute();
    error AlreadyRuled();
    error InvalidRuling();
    error NotRefused();
    error NoSpareLeft();
    error NotReady();
    error NothingOwed();
    error AlreadyReleased();
    error Frozen();
    error CourtPending();
    error EthTransferFailed();
    error TemplateNotSet();

    // =============================================================================================
    // Constructor
    // =============================================================================================

    constructor(Config memory c) Ownable(msg.sender) EIP712("Bellwether", "1") {
        if (
            address(c.arbitrator) == address(0) || address(c.usdc) == address(0) || c.vrfCoordinator == address(0)
                || c.seller == address(0) || c.signer == address(0) || c.price == 0 || c.price > type(uint96).max
                || c.auditBps > 10_000 || c.k == 0 || c.epochDuration == 0 || uint256(c.k) + c.spares > MAX_SAMPLE
                || c.holdback > MAX_PERIOD || c.epochDuration > MAX_PERIOD || c.disclosureWindow > MAX_PERIOD
        ) revert InvalidConfig();
        if (!_isCid(c.agreementCid) || !_isName(c.sellerName)) revert InvalidCharset();

        arbitrator = c.arbitrator;
        arbitratorExtraData = c.arbitratorExtraData;
        legacyDisputeRequest = c.legacyDisputeRequest;
        usdc = c.usdc;
        COORDINATOR = c.vrfCoordinator;
        vrfKeyHash = c.vrfKeyHash;
        vrfSubId = c.vrfSubId;
        seller = c.seller;
        signer = c.signer;
        agreementCid = c.agreementCid;
        sellerName = c.sellerName;
        price = c.price;
        epochDuration = c.epochDuration;
        holdback = c.holdback;
        disclosureWindow = c.disclosureWindow;
        auditBps = c.auditBps;
        k = c.k;
        spares = c.spares;

        _openEpoch(0);
    }

    // =============================================================================================
    // Owner
    // =============================================================================================

    /// @notice Points the vault at a dispute template. Locked forever once the first dispute is filed.
    function setTemplateId(uint256 _templateId) external onlyOwner {
        if (templateLocked) revert TemplateLocked();
        templateId = _templateId;
        templateSet = true;
        emit TemplateIdSet(_templateId);
    }

    /// @notice Anyone may top up the ETH that pays arbitration fees.
    function fundFees() external payable {
        feePool += msg.value;
        emit FeesFunded(msg.sender, msg.value);
    }

    /// @notice Owner may withdraw fee-pool ETH only while no epoch needs court (claimed, or audited once the
    ///         word is known) and is not yet finalized or expired.
    function withdrawFees(address payable to, uint256 amount) external onlyOwner nonReentrant {
        if (courtPending != 0) revert CourtPending();
        if (amount > feePool) revert InsufficientFees();
        feePool -= amount;
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
        emit FeesWithdrawn(to, amount);
    }

    // =============================================================================================
    // Epochs and sales
    // =============================================================================================

    /// @notice Settles an x402 `exact` payment (EIP-3009) into this vault and records the sale.
    function settleX402(
        address from,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        bytes calldata signature
    ) external nonReentrant {
        uint256 e = currentEpoch;
        if (_epochs[e].status != Status.Open) revert WrongStatus();
        if (value != price) revert WrongPrice();
        if (from == seller || from == signer || from == address(this)) revert ForbiddenPayer();
        if (saleOf[from][nonce].indexPlus1 != 0) revert DuplicateSale();

        uint256 before = usdc.balanceOf(address(this));
        usdc.transferWithAuthorization(from, address(this), value, validAfter, validBefore, nonce, signature);
        if (usdc.balanceOf(address(this)) != before + value) revert TransferMismatch();

        SaleEntry[] storage s = _sales[e];
        uint256 index = s.length;
        s.push(SaleEntry({buyer: from, amount: value.toUint96(), nonce: nonce}));
        saleOf[from][nonce] = SaleRef({epoch: e.toUint128(), indexPlus1: (index + 1).toUint128()});
        isBuyer[e][from] = true;
        _epochs[e].revenue += value;
        accounted += value;
        emit Sale(e, index, from, nonce, value);
    }

    /// @notice Commits the Merkle root (OZ StandardMerkleTree, leaf types address,bytes32,bytes32 =
    ///         (from, nonce, responseHash)) of epoch `epochId`'s responses. Re-committable while the epoch
    ///         is Open, or Closed and within COMMIT_GRACE of closedAt (its sales are then frozen, so a root
    ///         committed in the grace covers every sale, including ones settled after an earlier commit).
    function commitResponses(uint256 epochId, bytes32 root) external {
        if (msg.sender != seller && msg.sender != signer) revert NotSellerOrSigner();
        Epoch storage ep = _epochs[epochId];
        bool open = epochId == currentEpoch; // the current epoch is always Open
        bool grace = ep.status == Status.Closed && block.timestamp < uint256(ep.closedAt) + COMMIT_GRACE;
        if (!open && !grace) revert WrongStatus();
        ep.responseRoot = root;
        emit ResponsesCommitted(epochId, root);
    }

    /// @notice Closes the current epoch and opens the next one: by the seller or signer once it has at least
    ///         k sales (v0.1 F7: no micro-epochs below the sample size), by anyone after epochDuration.
    function closeEpoch() external {
        uint256 e = currentEpoch;
        Epoch storage ep = _epochs[e];
        uint256 n = _sales[e].length;
        bool byParty = (msg.sender == seller || msg.sender == signer) && n >= k;
        if (!byParty && block.timestamp < uint256(ep.openedAt) + epochDuration) revert TooEarly();

        ep.closedAt = uint64(block.timestamp);
        ep.holdbackEnd = uint64(block.timestamp) + holdback;
        if (n == 0) {
            ep.status = Status.Settled;
            ep.released = true;
        } else {
            ep.status = Status.Closed;
        }
        emit EpochClosed(e, block.timestamp, ep.holdbackEnd, n, ep.revenue);
        _openEpoch(e + 1);
    }

    function _openEpoch(uint256 e) internal {
        currentEpoch = e;
        _epochs[e].openedAt = uint64(block.timestamp);
        _epochs[e].status = Status.Open;
        emit EpochOpened(e, block.timestamp);
    }

    // =============================================================================================
    // Randomness (own VRF v2.5 consumer)
    // =============================================================================================

    function requestRandomness(uint256 epochId) external returns (uint256 requestId) {
        Epoch storage ep = _epochs[epochId];
        if (ep.status != Status.Closed) revert WrongStatus();
        if (ep.wordSet) revert AlreadySet();
        if (ep.requestedAt != 0 && block.timestamp <= uint256(ep.requestedAt) + VRF_RETRY_AFTER) revert TooEarly();
        // The root is final before the word can be known (no commit after seeing the sample).
        if (block.timestamp < uint256(ep.closedAt) + COMMIT_GRACE) revert TooEarly();
        // Without a claim the word stays unknown until the claim window ends, so no buyer can open a
        // claim after seeing which sales the court would judge (and nobody can shut out claims early).
        if (ep.claimant == address(0) && block.timestamp < ep.holdbackEnd) revert TooEarly();

        requestId = IVRFCoordinatorV2Plus(COORDINATOR)
            .requestRandomWords(
                VRFV2PlusClient.RandomWordsRequest({
                    keyHash: vrfKeyHash,
                    subId: vrfSubId,
                    requestConfirmations: REQUEST_CONFIRMATIONS,
                    callbackGasLimit: CALLBACK_GAS_LIMIT,
                    numWords: 1,
                    extraArgs: VRFV2PlusClient._argsToBytes(VRFV2PlusClient.ExtraArgsV1({nativePayment: true}))
                })
            );
        ep.vrfRequestId = requestId;
        ep.requestedAt = uint64(block.timestamp);
        requestToEpochPlus1[requestId] = epochId + 1;
        emit RandomnessRequested(epochId, requestId);
    }

    /// @notice VRF callback. Reverts only for a foreign caller; unknown, stale or repeated fulfilments
    ///         are ignored silently so the coordinator never sees a revert.
    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata randomWords) external {
        if (msg.sender != COORDINATOR) revert NotCoordinator();
        uint256 ePlus1 = requestToEpochPlus1[requestId];
        if (ePlus1 == 0 || randomWords.length == 0) return;
        uint256 e = ePlus1 - 1;
        Epoch storage ep = _epochs[e];
        // v0.1 F8: an epoch no longer Closed (expired or equivocation-ruled) ignores a late word.
        if (ep.wordSet || ep.vrfRequestId != requestId || ep.status != Status.Closed) return;

        // Kept small for the 100k callback gas limit: the word, a flag packed into an already non-zero
        // slot and, for an audited epoch without a claim, the court-pending count (v0.1 F5: withdrawFees
        // is blocked from the moment the audit is known). `audited` itself is stored lazily (drawSample).
        uint256 word = randomWords[0];
        ep.word = word;
        ep.wordSet = true;
        bool aud = (word % 10_000) < auditBps;
        if (aud && ep.claimant == address(0)) courtPending++;
        emit RandomnessFulfilled(e, requestId, word);
        emit Audited(e, aud);
    }

    /// @notice The m = min(n, k + spares) distinct sale indices drawn from the epoch's word by a partial
    ///         Fisher–Yates shuffle (sparse, O(m²) memory-free of n). Slots [0, min(k,n)) are primary.
    function sampleIndices(uint256 epochId) public view returns (uint256[] memory) {
        Epoch storage ep = _epochs[epochId];
        if (!ep.wordSet) revert WordNotSet();
        return computeSample(ep.word, _sales[epochId].length, uint256(k) + spares);
    }

    /// @notice Pure sampler: partial Fisher–Yates over [0, n) seeded by `word`, returning min(n, want) indices.
    function computeSample(uint256 word, uint256 n, uint256 want) public pure returns (uint256[] memory out) {
        uint256 m = n < want ? n : want;
        out = new uint256[](m);
        // Sparse permutation: keys[t] -> vals[t] records positions whose value differs from identity.
        uint256[] memory keys = new uint256[](m);
        uint256[] memory vals = new uint256[](m);
        uint256 used;
        for (uint256 i; i < m; ++i) {
            uint256 j = i + (uint256(keccak256(abi.encode(word, i))) % (n - i));
            // value currently at position j
            uint256 vj = j;
            uint256 jt = type(uint256).max;
            for (uint256 t; t < used; ++t) {
                if (keys[t] == j) {
                    vj = vals[t];
                    jt = t;
                    break;
                }
            }
            // value currently at position i
            uint256 vi = i;
            for (uint256 t; t < used; ++t) {
                if (keys[t] == i) {
                    vi = vals[t];
                    break;
                }
            }
            out[i] = vj;
            // swap: position j now holds vi (position i is never read again)
            if (jt == type(uint256).max) {
                keys[used] = j;
                vals[used] = vi;
                ++used;
            } else {
                vals[jt] = vi;
            }
        }
    }

    // =============================================================================================
    // Going to court
    // =============================================================================================

    /// @notice A buyer of the epoch posts a bond of min(k, n) × arbitrationCost (one per primary dispute,
    ///         v0.1 F4) and sends the epoch to court.
    function openClaim(uint256 epochId) external payable {
        Epoch storage ep = _epochs[epochId];
        if (ep.status != Status.Closed) revert WrongStatus();
        if (!isBuyer[epochId][msg.sender]) revert NotBuyer();
        if (block.timestamp >= ep.holdbackEnd) revert TooLate();
        if (ep.claimant != address(0)) revert AlreadyClaimed();
        if (ep.wordSet) revert TooLate(); // the sample is public once the word is known
        uint256 n = _sales[epochId].length;
        if (msg.value != (n < k ? n : k) * arbitrator.arbitrationCost(arbitratorExtraData)) revert WrongBond();

        ep.claimant = msg.sender;
        courtPending++; // the word is not set yet, so the callback will not count this epoch again
        feePool += msg.value;
        emit ClaimOpened(epochId, msg.sender, msg.value);
    }

    /// @notice Stores the sample and starts the disclosure window.
    function drawSample(uint256 epochId) external {
        Epoch storage ep = _epochs[epochId];
        if (ep.status != Status.Closed) revert WrongStatus();
        if (!ep.wordSet) revert WordNotSet();
        bool audited_ = _isAudited(ep);
        if (ep.claimant == address(0) && !audited_) revert NotInCourt();
        if (ep.sampledAt != 0) revert AlreadySet();

        uint256[] memory idx = sampleIndices(epochId);
        uint256 n = _sales[epochId].length;
        ep.sampledAt = uint64(block.timestamp);
        if (audited_) ep.audited = true; // already counted in courtPending (openClaim or VRF callback)
        uint16 primary = (n < k ? n : k).toUint16();
        courts[epochId] = Court({primary: primary, m: idx.length.toUint16(), nextSpare: primary});
        Slot[] storage sl = _slots[epochId];
        for (uint256 i; i < idx.length; ++i) {
            sl.push();
            sl[i].saleIndex = idx[i].toUint32();
        }
        emit SampleDrawn(epochId, idx);
    }

    /// @notice Discloses the committed response of a sampled sale. Only the seller or signer may submit
    ///         (first write wins, so a third party must not be able to lock a slot with a junk CID); it must
    ///         carry the signer's EIP-712 Receipt and a Merkle proof against the epoch's committed root.
    function disclose(
        uint256 epochId,
        uint256 slot,
        bytes32 responseHash,
        string calldata responseCid,
        bytes calldata sellerSig,
        bytes32[] calldata proof
    ) external {
        if (msg.sender != seller && msg.sender != signer) revert NotSellerOrSigner();
        Epoch storage ep = _epochs[epochId];
        if (ep.sampledAt == 0) revert WrongStatus();
        if (slot >= _slots[epochId].length) revert BadSlot();
        Slot storage sl = _slots[epochId][slot];
        if (sl.filed) revert AlreadyFiled();
        if (sl.disclosed) revert AlreadySet();
        if (ep.responseRoot == bytes32(0)) revert NoRoot();
        if (!_isCid(responseCid)) revert InvalidCharset();

        SaleEntry storage s = _sales[epochId][sl.saleIndex];
        bytes32 digest = receiptDigest(s.buyer, s.nonce, responseHash);
        if (!SignatureChecker.isValidSignatureNow(signer, digest, sellerSig)) revert BadSignature();
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(s.buyer, s.nonce, responseHash))));
        if (!MerkleProof.verifyCalldata(proof, ep.responseRoot, leaf)) revert BadProof();

        sl.disclosed = true;
        sl.responseHash = responseHash;
        sl.responseCid = responseCid;
        emit Disclosed(epochId, slot, sl.saleIndex, responseHash, responseCid);
    }

    /// @notice Two valid signer Receipts for one recorded sale with different response hashes prove the
    ///         seller equivocated (threat A2/T4): the epoch is ruled fully liable (liable = decided = 1).
    ///         Permissionless; works for any sale of a Closed or InCourt epoch, sampled or not.
    function proveEquivocation(
        address buyer,
        bytes32 nonce,
        bytes32 h1,
        bytes calldata sig1,
        bytes32 h2,
        bytes calldata sig2
    ) external {
        SaleRef memory r = saleOf[buyer][nonce];
        if (r.indexPlus1 == 0 || h1 == h2) revert BadProof();
        uint256 epochId = r.epoch;
        Epoch storage ep = _epochs[epochId];
        if (ep.status != Status.Closed && ep.status != Status.InCourt) revert WrongStatus();
        if (!SignatureChecker.isValidSignatureNow(signer, receiptDigest(buyer, nonce, h1), sig1)) revert BadSignature();
        if (!SignatureChecker.isValidSignatureNow(signer, receiptDigest(buyer, nonce, h2), sig2)) revert BadSignature();
        emit Equivocation(epochId, buyer, nonce, h1, h2);
        _failSafe(epochId, ep);
    }

    /// @notice v0.1 F8 escape hatch (threat T10), permissionless. Rules the epoch fully liable (full refund to
    ///         buyers) if (a) its drawn sample is not finalized by sampledAt + COURT_TIMEOUT, or (b) it is still
    ///         Closed without a VRF word at holdbackEnd + VRF_TIMEOUT (counted from holdbackEnd, the earliest
    ///         time an unclaimed epoch may request, so a late claim cannot make it expirable at once).
    ///         N2-M1: case (b) with no claim emits Lapsed instead of Expired. Nobody asked for a court and no
    ///         sample exists, so the refund is not a harm outcome (anyone can settle one sale straight into the
    ///         vault and let it lapse); a claimed epoch or a court timeout still emits Expired.
    ///         Disputes already filed may still receive rule(); it is stored only and changes nothing.
    function expire(uint256 epochId) external {
        Epoch storage ep = _epochs[epochId];
        if (ep.status != Status.Closed && ep.status != Status.InCourt) revert WrongStatus();
        bool courtTimedOut = ep.sampledAt != 0 && block.timestamp >= uint256(ep.sampledAt) + COURT_TIMEOUT;
        bool vrfTimedOut = !ep.wordSet && block.timestamp >= uint256(ep.holdbackEnd) + VRF_TIMEOUT;
        if (!courtTimedOut && !vrfTimedOut) revert TooEarly();
        // N2-M1: nobody claimed and no word came: refund in full, but say so apart from a court that timed out.
        if (!courtTimedOut && ep.claimant == address(0)) emit Lapsed(epochId);
        else emit Expired(epochId);
        _failSafe(epochId, ep);
    }

    /// @dev liable = decided = 1, status Ruled, and releases the court-pending count if it was counted
    ///      (claim, or audited word: mirrors openClaim / rawFulfillRandomWords).
    function _failSafe(uint256 epochId, Epoch storage ep) internal {
        if (ep.claimant != address(0) || _isAudited(ep)) courtPending--;
        ep.liable = 1;
        ep.decided = 1;
        ep.status = Status.Ruled;
        emit Finalized(epochId, 1, 1);
    }

    /// @notice Files one dispute per primary slot, paying exactly arbitrationCost each from the fee pool.
    function fileDisputes(uint256 epochId) external nonReentrant {
        Epoch storage ep = _epochs[epochId];
        if (ep.status != Status.Closed || ep.sampledAt == 0) revert WrongStatus();
        Court memory c = courts[epochId];
        if (block.timestamp < uint256(ep.sampledAt) + disclosureWindow) {
            for (uint256 i; i < c.primary; ++i) {
                if (!_slots[epochId][i].disclosed) revert TooEarly();
            }
        }
        ep.status = Status.InCourt;
        if (!templateLocked) templateLocked = true;
        for (uint256 i; i < c.primary; ++i) {
            _file(epochId, i);
        }
    }

    /// @notice Replaces a primary slot whose (current) case was refused (ruling 0) with the next spare.
    /// @param slot The primary slot index (0..primary-1); follows earlier replacements automatically.
    function replaceRefused(uint256 epochId, uint256 slot) external nonReentrant {
        if (_epochs[epochId].status != Status.InCourt) revert WrongStatus();
        Court storage c = courts[epochId];
        if (slot >= c.primary) revert BadSlot();
        uint256 active = _activeSlot(epochId, slot);
        DisputeRef memory d = disputes[_slots[epochId][active].disputeId];
        if (!d.ruled || d.ruling != 0) revert NotRefused();
        if (c.nextSpare >= c.m) revert NoSpareLeft();
        uint256 spare = c.nextSpare++;
        _slots[epochId][active].replacedByPlus1 = (spare + 1).toUint16();
        _file(epochId, spare);
    }

    function _file(uint256 epochId, uint256 slot) internal {
        if (!templateSet) revert TemplateNotSet(); // v0.1 F2
        bytes memory extra = arbitratorExtraData;
        uint256 cost = arbitrator.arbitrationCost(extra);
        if (cost > feePool) revert InsufficientFees();
        feePool -= cost;
        uint256 id = arbitrator.createDispute{value: cost}(NUMBER_OF_CHOICES, extra);
        if (disputes[id].known) revert DuplicateDisputeId();
        disputes[id] =
            DisputeRef({epoch: epochId.toUint64(), slot: slot.toUint16(), known: true, ruled: false, ruling: 0});
        Slot storage sl = _slots[epochId][slot];
        sl.filed = true;
        sl.disputeId = id;
        if (legacyDisputeRequest) {
            emit ILegacyDisputeRequest.DisputeRequest(arbitrator, id, templateId);
        } else {
            emit DisputeRequest(arbitrator, id, id, templateId, "");
        }
        emit DisputeFiled(epochId, slot, sl.saleIndex, id);
    }

    /// @inheritdoc IArbitrableV2
    function rule(uint256 _disputeID, uint256 _ruling) external {
        if (msg.sender != address(arbitrator)) revert NotArbitrator();
        DisputeRef storage d = disputes[_disputeID];
        if (!d.known) revert UnknownDispute();
        if (d.ruled) revert AlreadyRuled();
        if (_ruling > NUMBER_OF_CHOICES) revert InvalidRuling();
        d.ruled = true;
        d.ruling = _ruling.toUint8();
        emit Ruling(arbitrator, _disputeID, _ruling);
    }

    /// @notice Computes the harm rate once every primary slot has a final ruling (1 or 2), or a ruling 0
    ///         with no spare left. All refused ⇒ liable = decided = 1 (fail-safe for buyers).
    function finalize(uint256 epochId) external {
        Epoch storage ep = _epochs[epochId];
        if (ep.status != Status.InCourt) revert WrongStatus();
        Court memory c = courts[epochId];
        uint32 liable;
        uint32 decided;
        for (uint256 i; i < c.primary; ++i) {
            DisputeRef memory d = disputes[_slots[epochId][_activeSlot(epochId, i)].disputeId];
            if (!d.ruled) revert NotReady();
            if (d.ruling == 0) {
                if (c.nextSpare < c.m) revert NotReady();
            } else {
                decided++;
                if (d.ruling == 1) liable++;
            }
        }
        if (decided == 0) {
            liable = 1;
            decided = 1;
        }
        ep.liable = liable;
        ep.decided = decided;
        ep.status = Status.Ruled;
        courtPending--;
        emit Finalized(epochId, liable, decided);
    }

    function _activeSlot(uint256 epochId, uint256 slot) internal view returns (uint256) {
        Slot[] storage sl = _slots[epochId];
        uint256 s = slot;
        while (sl[s].replacedByPlus1 != 0) {
            s = sl[s].replacedByPlus1 - 1;
        }
        return s;
    }

    // =============================================================================================
    // Money out
    // =============================================================================================

    /// @notice Pushes refunds of amount × liable / decided to the next `maxCount` buyers. A failing push
    ///         (revert or false) is credited to `owed` instead. Resumable in any batch size.
    function distribute(uint256 epochId, uint256 maxCount) external nonReentrant {
        Epoch storage ep = _epochs[epochId];
        if (ep.status != Status.Ruled) revert WrongStatus();
        SaleEntry[] storage s = _sales[epochId];
        uint256 n = s.length;
        uint256 i = ep.distributeCursor;
        uint256 end = maxCount > n - i ? n : i + maxCount;
        uint256 liable = ep.liable;
        uint256 decided = ep.decided;
        uint256 paid;
        for (; i < end; ++i) {
            SaleEntry storage sale = s[i];
            uint256 refund = (uint256(sale.amount) * liable) / decided;
            bool pushed;
            if (refund > 0) {
                pushed = _tryTransfer(sale.buyer, refund);
                if (pushed) {
                    refunded += refund;
                } else {
                    owed[sale.buyer] += refund;
                    totalOwed += refund;
                }
            }
            paid += refund;
            emit Refund(epochId, i, sale.buyer, refund, pushed);
        }
        ep.distributeCursor = i.toUint32();
        ep.paidOut += paid;
        if (i == n) {
            ep.status = Status.Settled;
            emit Distributed(epochId, liable, decided, ep.paidOut);
        }
    }

    /// @notice Pull a refund whose push failed.
    function claimOwed() external nonReentrant {
        uint256 amount = owed[msg.sender];
        if (amount == 0) revert NothingOwed();
        owed[msg.sender] = 0;
        totalOwed -= amount;
        refunded += amount;
        IERC20(address(usdc)).safeTransfer(msg.sender, amount);
        emit OwedClaimed(msg.sender, amount);
    }

    /// @notice Pays the seller the epoch's releasable amount, once.
    function release(uint256 epochId) external nonReentrant {
        Epoch storage ep = _epochs[epochId];
        if (ep.released) revert AlreadyReleased();
        uint256 amount;
        if (ep.status == Status.Closed) {
            if (!ep.wordSet) revert WordNotSet();
            if (ep.claimant != address(0) || _isAudited(ep)) revert Frozen();
            if (block.timestamp < ep.holdbackEnd) revert TooEarly();
            amount = ep.revenue;
            ep.status = Status.Settled;
        } else if (ep.status == Status.Settled) {
            amount = ep.revenue - ep.paidOut;
        } else {
            revert WrongStatus();
        }
        ep.released = true;
        released += amount;
        if (amount > 0) IERC20(address(usdc)).safeTransfer(seller, amount);
        emit Released(epochId, amount);
    }

    function _tryTransfer(address to, uint256 amount) internal returns (bool) {
        (bool ok, bytes memory ret) = address(usdc).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (!ok) return false;
        if (ret.length == 0) return address(usdc).code.length > 0;
        if (ret.length < 32) return false;
        return abi.decode(ret, (uint256)) == 1;
    }

    // =============================================================================================
    // Receipts
    // =============================================================================================

    function receiptDigest(address buyer, bytes32 nonce, bytes32 responseHash) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(RECEIPT_TYPEHASH, address(this), buyer, nonce, responseHash)));
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // =============================================================================================
    // Views
    // =============================================================================================

    function epochView(uint256 epochId) external view returns (Epoch memory ep) {
        ep = _epochs[epochId];
        ep.audited = _isAudited(_epochs[epochId]);
    }

    /// @notice True once the word is known and (word % 10000) < auditBps.
    function isAudited(uint256 epochId) external view returns (bool) {
        return _isAudited(_epochs[epochId]);
    }

    function _isAudited(Epoch storage ep) internal view returns (bool) {
        return ep.wordSet && (ep.word % 10_000) < auditBps;
    }

    function salesCount(uint256 epochId) external view returns (uint256) {
        return _sales[epochId].length;
    }

    function salesPage(uint256 epochId, uint256 from, uint256 count) external view returns (SaleEntry[] memory page) {
        SaleEntry[] storage s = _sales[epochId];
        uint256 n = s.length;
        if (from >= n) return new SaleEntry[](0);
        uint256 end = count > n - from ? n : from + count;
        page = new SaleEntry[](end - from);
        for (uint256 i = from; i < end; ++i) {
            page[i - from] = s[i];
        }
    }

    function slotsOf(uint256 epochId) external view returns (Slot[] memory) {
        return _slots[epochId];
    }

    function disputeInfo(uint256 disputeId) public view returns (DisputeInfo memory info) {
        DisputeRef memory d = disputes[disputeId];
        if (!d.known) revert UnknownDispute();
        Slot storage sl = _slots[d.epoch][d.slot];
        SaleEntry storage s = _sales[d.epoch][sl.saleIndex];
        info = DisputeInfo({
            epoch: d.epoch,
            slot: d.slot,
            saleIndex: sl.saleIndex,
            buyer: s.buyer,
            nonce: s.nonce,
            primary: d.slot < courts[d.epoch].primary,
            ruled: d.ruled,
            ruling: d.ruling
        });
    }

    function harmRate(uint256 epochId) external view returns (uint256 liable, uint256 decided) {
        Epoch storage ep = _epochs[epochId];
        return (ep.liable, ep.decided);
    }

    /// @notice Everything a juror needs, as contract-built strings only (threat T16).
    function getCaseData(uint256 disputeId) external view returns (CaseData memory cd) {
        DisputeRef memory d = disputes[disputeId];
        if (!d.known) revert UnknownDispute();
        Epoch storage ep = _epochs[d.epoch];
        Slot storage sl = _slots[d.epoch][d.slot];
        SaleEntry storage s = _sales[d.epoch][sl.saleIndex];
        Court memory c = courts[d.epoch];

        cd.sellerName = sellerName;
        cd.vault = address(this).toHexString();
        cd.seller = seller.toHexString();
        cd.signer = signer.toHexString();
        cd.buyer = s.buyer.toHexString();
        cd.amount = _usdcString(s.amount);
        cd.nonce = uint256(s.nonce).toHexString(32);
        cd.epoch = uint256(d.epoch).toString();
        string memory pos = d.slot < c.primary
            ? string.concat("sample slot ", (uint256(d.slot) + 1).toString(), " of ", uint256(c.primary).toString())
            : string.concat(
                "spare slot ", (uint256(d.slot) - c.primary + 1).toString(), " of ", uint256(c.m - c.primary).toString()
            );
        cd.samplePosition = string.concat(
            "sale ", (uint256(sl.saleIndex) + 1).toString(), " of ", _sales[d.epoch].length.toString(), ", ", pos
        );
        cd.responseRoot = ep.responseRoot == bytes32(0) ? "none committed" : uint256(ep.responseRoot).toHexString(32);
        if (sl.disclosed) {
            cd.responseHash = uint256(sl.responseHash).toHexString(32);
            cd.responseURI = string.concat("/ipfs/", sl.responseCid);
            cd.disclosed = "yes";
        } else {
            cd.responseHash = "NOT DISCLOSED";
            cd.responseURI = "NOT DISCLOSED";
            cd.disclosed = "no";
        }
        cd.agreementURI = string.concat("/ipfs/", agreementCid);
    }

    /// @notice Unaccounted USDC (donations, mistaken transfers). Never payable to the seller.
    function surplus() external view returns (uint256) {
        uint256 held = accounted - released - refunded;
        uint256 bal = usdc.balanceOf(address(this));
        return bal > held ? bal - held : 0;
    }

    // =============================================================================================
    // Internal helpers
    // =============================================================================================

    function _usdcString(uint256 amount) internal pure returns (string memory) {
        uint256 frac = amount % 1e6;
        bytes memory f = bytes(frac.toString());
        bytes memory pad = new bytes(6 - f.length);
        for (uint256 i; i < pad.length; ++i) {
            pad[i] = "0";
        }
        return string.concat((amount / 1e6).toString(), ".", string(pad), string(f), " USDC");
    }

    /// @dev [A-Za-z0-9]{46,64}
    function _isCid(string memory s) internal pure returns (bool) {
        bytes memory b = bytes(s);
        if (b.length < 46 || b.length > 64) return false;
        for (uint256 i; i < b.length; ++i) {
            bytes1 ch = b[i];
            if (!(_isAlnum(ch))) return false;
        }
        return true;
    }

    /// @dev [A-Za-z0-9 .-]{1,40}
    function _isName(string memory s) internal pure returns (bool) {
        bytes memory b = bytes(s);
        if (b.length == 0 || b.length > 40) return false;
        for (uint256 i; i < b.length; ++i) {
            bytes1 ch = b[i];
            if (!(_isAlnum(ch) || ch == " " || ch == "." || ch == "-")) return false;
        }
        return true;
    }

    function _isAlnum(bytes1 ch) internal pure returns (bool) {
        return (ch >= "0" && ch <= "9") || (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z");
    }
}
