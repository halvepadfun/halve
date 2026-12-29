import sys,json,base64,pathlib
from solders.litesvm import LiteSVM
from solders.pubkey import Pubkey
from solders.transaction import VersionedTransaction
from solders.transaction_metadata import FailedTransactionMetadata
from solders.account import Account
sv=LiteSVM()
key=Pubkey.from_string
def info(k):
    a=sv.get_account(key(k))
    if not a:return None
    return dict(owner=str(a.owner),lamports=a.lamports,data=[base64.b64encode(a.data).decode(),'base64'],executable=a.executable,space=len(a.data),rentEpoch=0)
def call(m,p):
    c=sv.get_clock()
    ctx=lambda x:dict(context=dict(slot=c.slot),value=x)
    if m=='init':
        c.unix_timestamp=1700000000
        sv.set_clock(c)
        sv.airdrop(key(p[0]),1000000000)
        for k,path in p[1].items():sv.add_program_from_file(key(k),path)
        for k,a in p[2].items():sv.set_account(key(k),Account(int(a['lamports']),base64.b64decode(a['data'][0]),key(a['owner'])))
        return True
    if m=='getProgramAccounts':
        mint=bytes(key(p[1]['filters'][1]['memcmp']['bytes']))
        return ctx([dict(pubkey=str(k),account=info(str(k))) for k,a in sv.get_program_accounts(key(p[0])) if len(a.data)==165 and a.data[:32]==mint])
    if m=='advance':
        c.unix_timestamp+=p[0]
        sv.set_clock(c)
        return True
    if m=='getLatestBlockhash':
        # A wallet batch can send distinct transactions with the same hash.
        # Rotate when the fixture asks for another block, not after each send.
        sv.expire_blockhash()
        return ctx(dict(blockhash=str(sv.latest_blockhash()),lastValidBlockHeight=12345678))
    if m=='getAccountInfo':return ctx(info(p[0]))
    if m=='getMultipleAccounts':return ctx(list(map(info,p[0])))
    if m=='getBalance':return ctx(sv.get_balance(key(p[0])) or 0)
    if m=='getSlot':return c.slot
    if m=='getBlockTime':return c.unix_timestamp
    if m=='getMinimumBalanceForRentExemption':return sv.minimum_balance_for_rent_exemption(int(p[0]))
    if m=='getEpochInfo':return dict(epoch=0,absoluteSlot=c.slot,blockHeight=1,slotIndex=0,slotsInEpoch=432000,transactionCount=0)
    if m=='sendTransaction':
        tx=VersionedTransaction.from_bytes(base64.b64decode(p[0]))
        r=sv.send_transaction(tx)
        if isinstance(r,FailedTransactionMetadata):raise Exception(str(r.err())+' '+str(r.meta().logs()[-12:]))
        return str(tx.signatures[0])
    raise Exception(m)
for line in sys.stdin:
    try:
        req=json.loads(line)
        out=dict(result=call(req['method'],req.get('params',[])))
    except Exception as e:out=dict(error=str(e))
    print(json.dumps(out),flush=True)



