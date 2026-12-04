import re, sys, json
import os
_HERE=os.path.dirname(os.path.abspath(__file__))
SRC=os.path.normpath(os.path.join(_HERE,'../../..'))+'/'   # packages/contracts/test/
DST=os.path.normpath(os.path.join(_HERE,'..'))+'/'          # packages/contracts/test/escrow/ported/
cfg=json.load(open(sys.argv[1]))

def remove_block(s, header_regex):
    m=re.search(header_regex, s, re.M)
    if not m: raise SystemExit('missing '+header_regex)
    start=s.rfind('\n',0,m.start())+1
    # include preceding /// or // comment lines
    while True:
        prev_end=start-1
        prev_start=s.rfind('\n',0,prev_end)+1
        line=s[prev_start:prev_end]
        if line.strip().startswith('//'):
            start=prev_start
        else: break
    indent=re.match(r'\s*', s[m.start():]).group(0) if False else s[s.rfind('\n',0,m.start())+1:m.start()]
    # find matching brace from first '{' after m.end()
    i=s.index('{', m.start())
    depth=0
    while True:
        c=s[i]
        if c=='{': depth+=1
        elif c=='}':
            depth-=1
            if depth==0: break
        i+=1
    end=s.index('\n', i)+1
    if s[end:end+1]=='\n': end+=1
    return s[:start]+s[end:]

for f,spec in cfg.items():
    s=open(SRC+f).read()
    for name in spec.get('drop_functions',[]):
        s=remove_block(s, r'^\s*function '+re.escape(name)+r'\(')
    for name in spec.get('drop_contracts',[]):
        s=remove_block(s, r'^contract '+re.escape(name)+r'\b')
    for a,b in spec.get('replace',[]):
        if a not in s: raise SystemExit(f'{f}: replace miss {a!r}')
        s=s.replace(a,b)
    s=s.replace('"../src/BellwetherVault.sol"','"../../../src/escrow/BellwetherEscrowVault.sol"')
    s=s.replace('"../src/','"../../../src/')
    s=s.replace('"./utils/VaultFixture.sol"','"../utils/EscrowVaultFixture.sol"')
    s=s.replace('"./utils/','"../../utils/')
    s=re.sub(r'contract BellwetherVault(\w*)Test is VaultFixture', r'contract EscrowPorted\1Test is VaultFixture', s)
    s=re.sub(r'\bBellwetherVault\b','BellwetherEscrowVault',s)
    s=re.sub(r'\bVaultFixture\b','EscrowVaultFixture',s)
    s=re.sub(r'\bvault\.distribute\(','_distribute(',s)
    s=re.sub(r'\bvault\.release\(','_release(',s)
    s=s.replace('usdc.balanceOf(address(vault))','usdc.balanceOf(_store())')
    s=s.replace('vault.epochView(e).paidOut','_paidOut(e)')
    s=re.sub(r'vm\.expectRevert\(BellwetherEscrowVault\.AlreadyReleased\.selector\);\n(\s*)_release\((\w+)\);',
             r'vm.expectRevert(BellwetherEscrowVault.WrongStatus.selector); // escrow: release on a Settled epoch\n\1vault.release(\2);', s)
    for a,b in spec.get('post',[]):
        if a not in s: raise SystemExit(f'{f}: post miss {a!r}')
        s=s.replace(a,b)
    hdr=('// Ported to the escrow rail (docs/spec/escrow-rail.md §9.2) from test/'+f+' by a mechanical transform:\n'
         '// BellwetherVault -> BellwetherEscrowVault, VaultFixture -> EscrowVaultFixture (every sale is a real escrowed\n'
         '// auth-capture payment through BellwetherEscrowOperator), vault.distribute/release -> operator settle helpers,\n'
         '// vault USDC balance -> the operator TokenStore balance. Tests of v0-only money code are dropped (listed in\n'
         '// test/escrow/ported/README.md); edits beyond the transform are marked "escrow:".\n')
    s=s.replace('pragma solidity 0.8.30;\n','pragma solidity 0.8.30;\n\n'+hdr,1)
    out=DST+f.replace('BellwetherVault','EscrowPorted')
    open(out,'w').write(s)
    print('wrote',out)
