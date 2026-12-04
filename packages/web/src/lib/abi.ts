// BellwetherVault ABI subset (views the dashboard reads and every event), extracted from the Foundry build
// packages/contracts/out/BellwetherVault.sol/BellwetherVault.json (source: packages/contracts/src/BellwetherVault.sol).
// Regenerate if the contract changes.
export const vaultAbi = [
  {
    "type": "function",
    "name": "owner",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "agreementCid",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "string"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "arbitrator",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "auditBps",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint16"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "courts",
    "inputs": [
      {
        "name": "",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "primary",
        "type": "uint16"
      },
      {
        "name": "m",
        "type": "uint16"
      },
      {
        "name": "nextSpare",
        "type": "uint16"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "currentEpoch",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "disclosureWindow",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "disputeInfo",
    "inputs": [
      {
        "name": "disputeId",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "info",
        "type": "tuple",
        "components": [
          {
            "name": "epoch",
            "type": "uint256"
          },
          {
            "name": "slot",
            "type": "uint256"
          },
          {
            "name": "saleIndex",
            "type": "uint256"
          },
          {
            "name": "buyer",
            "type": "address"
          },
          {
            "name": "nonce",
            "type": "bytes32"
          },
          {
            "name": "primary",
            "type": "bool"
          },
          {
            "name": "ruled",
            "type": "bool"
          },
          {
            "name": "ruling",
            "type": "uint256"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "disputes",
    "inputs": [
      {
        "name": "",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "epoch",
        "type": "uint64"
      },
      {
        "name": "slot",
        "type": "uint16"
      },
      {
        "name": "known",
        "type": "bool"
      },
      {
        "name": "ruled",
        "type": "bool"
      },
      {
        "name": "ruling",
        "type": "uint8"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "epochDuration",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "epochView",
    "inputs": [
      {
        "name": "epochId",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "ep",
        "type": "tuple",
        "components": [
          {
            "name": "openedAt",
            "type": "uint64"
          },
          {
            "name": "closedAt",
            "type": "uint64"
          },
          {
            "name": "holdbackEnd",
            "type": "uint64"
          },
          {
            "name": "sampledAt",
            "type": "uint64"
          },
          {
            "name": "status",
            "type": "uint8"
          },
          {
            "name": "responseRoot",
            "type": "bytes32"
          },
          {
            "name": "revenue",
            "type": "uint256"
          },
          {
            "name": "vrfRequestId",
            "type": "uint256"
          },
          {
            "name": "word",
            "type": "uint256"
          },
          {
            "name": "audited",
            "type": "bool"
          },
          {
            "name": "claimant",
            "type": "address"
          },
          {
            "name": "liable",
            "type": "uint32"
          },
          {
            "name": "decided",
            "type": "uint32"
          },
          {
            "name": "distributeCursor",
            "type": "uint32"
          },
          {
            "name": "paidOut",
            "type": "uint256"
          },
          {
            "name": "requestedAt",
            "type": "uint64"
          },
          {
            "name": "wordSet",
            "type": "bool"
          },
          {
            "name": "released",
            "type": "bool"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "harmRate",
    "inputs": [
      {
        "name": "epochId",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "liable",
        "type": "uint256"
      },
      {
        "name": "decided",
        "type": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "holdback",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "isAudited",
    "inputs": [
      {
        "name": "epochId",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "k",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint8"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "price",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "salesCount",
    "inputs": [
      {
        "name": "epochId",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "salesPage",
    "inputs": [
      {
        "name": "epochId",
        "type": "uint256"
      },
      {
        "name": "from",
        "type": "uint256"
      },
      {
        "name": "count",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "page",
        "type": "tuple[]",
        "components": [
          {
            "name": "buyer",
            "type": "address"
          },
          {
            "name": "amount",
            "type": "uint96"
          },
          {
            "name": "nonce",
            "type": "bytes32"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "seller",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "sellerName",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "string"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "signer",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "slotsOf",
    "inputs": [
      {
        "name": "epochId",
        "type": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "tuple[]",
        "components": [
          {
            "name": "saleIndex",
            "type": "uint32"
          },
          {
            "name": "disclosed",
            "type": "bool"
          },
          {
            "name": "filed",
            "type": "bool"
          },
          {
            "name": "replacedByPlus1",
            "type": "uint16"
          },
          {
            "name": "disputeId",
            "type": "uint256"
          },
          {
            "name": "responseHash",
            "type": "bytes32"
          },
          {
            "name": "responseCid",
            "type": "string"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "spares",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint8"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "usdc",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "event",
    "name": "Audited",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "audited",
        "type": "bool",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "ClaimOpened",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "claimant",
        "type": "address",
        "indexed": true
      },
      {
        "name": "bond",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Disclosed",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "slot",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "saleIndex",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "responseHash",
        "type": "bytes32",
        "indexed": false
      },
      {
        "name": "responseCid",
        "type": "string",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "DisputeFiled",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "slot",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "saleIndex",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "disputeId",
        "type": "uint256",
        "indexed": true
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "DisputeRequest",
    "inputs": [
      {
        "name": "_arbitrator",
        "type": "address",
        "indexed": true
      },
      {
        "name": "_arbitratorDisputeID",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "_externalDisputeID",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "_templateId",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "_templateUri",
        "type": "string",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "DisputeRequest",
    "inputs": [
      {
        "name": "_arbitrator",
        "type": "address",
        "indexed": true
      },
      {
        "name": "_arbitratorDisputeID",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "_templateId",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Distributed",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "liable",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "decided",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "paidOut",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "EpochClosed",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "closedAt",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "holdbackEnd",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "sales",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "revenue",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "EpochOpened",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "openedAt",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Equivocation",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "buyer",
        "type": "address",
        "indexed": true
      },
      {
        "name": "nonce",
        "type": "bytes32",
        "indexed": false
      },
      {
        "name": "h1",
        "type": "bytes32",
        "indexed": false
      },
      {
        "name": "h2",
        "type": "bytes32",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Lapsed",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OwedClaimed",
    "inputs": [
      {
        "name": "buyer",
        "type": "address",
        "indexed": true
      },
      {
        "name": "amount",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Expired",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Finalized",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "liable",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "decided",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "RandomnessFulfilled",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "requestId",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "word",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "RandomnessRequested",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "requestId",
        "type": "uint256",
        "indexed": true
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Refund",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "index",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "buyer",
        "type": "address",
        "indexed": true
      },
      {
        "name": "amount",
        "type": "uint256",
        "indexed": false
      },
      {
        "name": "pushed",
        "type": "bool",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Released",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "amount",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "ResponsesCommitted",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "root",
        "type": "bytes32",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Ruling",
    "inputs": [
      {
        "name": "_arbitrator",
        "type": "address",
        "indexed": true
      },
      {
        "name": "_disputeID",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "_ruling",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "Sale",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "index",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "from",
        "type": "address",
        "indexed": true
      },
      {
        "name": "nonce",
        "type": "bytes32",
        "indexed": false
      },
      {
        "name": "value",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "SampleDrawn",
    "inputs": [
      {
        "name": "epoch",
        "type": "uint256",
        "indexed": true
      },
      {
        "name": "indices",
        "type": "uint256[]",
        "indexed": false
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "TemplateIdSet",
    "inputs": [
      {
        "name": "templateId",
        "type": "uint256",
        "indexed": false
      }
    ],
    "anonymous": false
  }
] as const;

/** KlerosCore (v2 testnet) reads; same signatures as packages/ops/lib/chain.ts coreAbi. */
export const klerosCoreAbi = [
  {
    type: "function",
    name: "disputes",
    stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [
      { name: "courtID", type: "uint96" },
      { name: "arbitrated", type: "address" },
      { name: "period", type: "uint8" },
      { name: "ruled", type: "bool" },
      { name: "lastPeriodChange", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "currentRuling",
    stateMutability: "view",
    inputs: [{ name: "", type: "uint256" }],
    outputs: [
      { name: "ruling", type: "uint256" },
      { name: "tied", type: "bool" },
      { name: "overridden", type: "bool" },
    ],
  },
  {
    type: "function",
    name: "appealPeriod",
    stateMutability: "view",
    inputs: [{ name: "_disputeID", type: "uint256" }],
    outputs: [
      { name: "start", type: "uint256" },
      { name: "end", type: "uint256" },
    ],
  },
] as const;

/** DisputeKitClassic: one VoteCast per juror vote, carrying the juror's justification. */
export const disputeKitAbi = [
  {
    type: "event",
    name: "VoteCast",
    anonymous: false,
    inputs: [
      { name: "_coreDisputeID", type: "uint256", indexed: true },
      { name: "_juror", type: "address", indexed: true },
      { name: "_voteIDs", type: "uint256[]", indexed: false },
      { name: "_choice", type: "uint256", indexed: true },
      { name: "_justification", type: "string", indexed: false },
    ],
  },
] as const;

/** EvidenceModule: the Case file is submitted inline as a JSON string (name, description, fileURI). */
export const evidenceAbi = [
  {
    type: "event",
    name: "Evidence",
    anonymous: false,
    inputs: [
      { name: "_externalDisputeID", type: "uint256", indexed: true },
      { name: "_party", type: "address", indexed: true },
      { name: "_evidence", type: "string", indexed: false },
    ],
  },
] as const;

/** ENS: Universal Resolver resolve(bytes,bytes), resolver profiles, and the ENSv2 registry reads (packages/ens/src/resolve.ts). */
export const universalResolverAbi = [
  {
    type: "function",
    name: "resolve",
    stateMutability: "view",
    inputs: [
      { name: "name", type: "bytes" },
      { name: "data", type: "bytes" },
    ],
    outputs: [
      { name: "", type: "bytes" },
      { name: "", type: "address" },
    ],
  },
  { type: "error", name: "ResolverNotFound", inputs: [{ name: "name", type: "bytes" }] },
  { type: "error", name: "ResolverNotContract", inputs: [{ name: "name", type: "bytes" }, { name: "resolver", type: "address" }] },
  { type: "error", name: "ResolverError", inputs: [{ name: "errorData", type: "bytes" }] },
  { type: "error", name: "UnsupportedResolverProfile", inputs: [{ name: "selector", type: "bytes4" }] },
  { type: "error", name: "HttpError", inputs: [{ name: "status", type: "uint16" }, { name: "message", type: "string" }] },
] as const;

export const resolverReadAbi = [
  {
    type: "function",
    name: "text",
    stateMutability: "view",
    inputs: [
      { name: "node", type: "bytes32" },
      { name: "key", type: "string" },
    ],
    outputs: [{ name: "", type: "string" }],
  },
  {
    type: "function",
    name: "addr",
    stateMutability: "view",
    inputs: [
      { name: "node", type: "bytes32" },
      { name: "coinType", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bytes" }],
  },
  {
    type: "function",
    name: "data",
    stateMutability: "view",
    inputs: [
      { name: "node", type: "bytes32" },
      { name: "key", type: "string" },
    ],
    outputs: [{ name: "", type: "bytes" }],
  },
] as const;

export const registryReadAbi = [
  {
    type: "function",
    name: "getSubregistry",
    stateMutability: "view",
    inputs: [{ name: "label", type: "string" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "getResolver",
    stateMutability: "view",
    inputs: [{ name: "label", type: "string" }],
    outputs: [{ name: "", type: "address" }],
  },
] as const;
