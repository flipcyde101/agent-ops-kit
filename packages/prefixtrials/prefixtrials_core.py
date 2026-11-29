"""Offline one-factor cache experiment planner."""

def _require(ok):
    if not ok:
        raise ValueError('Invalid trial input')

def _integer(v):
    return type(v) is int and v >= 0

def _order(v):
    return isinstance(v, list) and bool(v) and all(isinstance(x,str) and bool(x.strip()) for x in v) and len(set(v)) == len(v)

def _context(v):
    _require(isinstance(v,dict))
    _require(all(isinstance(v.get(k),str) and bool(v[k].strip()) for k in ('provider','model','phase')))
    _require(_integer(v.get('intervalMs')) and _order(v.get('toolOrder')))

def evaluate_trial(data):
    _require(isinstance(data,dict) and type(data.get('schemaVersion')) is int and data['schemaVersion']==1)
    _require(data.get('factor')=='toolOrder')
    b=data.get('baseline'); _context(b)
    v=data.get('variantOrder'); _require(_order(v) and sorted(v)==sorted(b['toolOrder']) and v!=b['toolOrder'])
    plan={k:dict(b,toolOrder=list(v if k=='AB2' else b['toolOrder'])) for k in ('AA1','AA2','AB1','AB2')}
    obs=data.get('observations',{}); _require(isinstance(obs,dict) and not set(obs)-set(plan))
    unknown=[]; compatible={}
    for k in plan:
        o=obs.get(k)
        if o is None:
            unknown.append(k); compatible[k]=True; continue
        _context(o)
        _require(_integer(o.get('promptTokens')))
        read=o.get('cacheReadTokens')
        _require(read is None or (_integer(read) and read<=o['promptTokens']))
        compatible[k]=all(o.get(f)==plan[k][f] for f in plan[k])
        if read is None: unknown.append(k+'.cacheReadTokens')
    pairs={}
    for name,a,z in [('AA','AA1','AA2'),('AB','AB1','AB2')]:
        complete=all(isinstance(obs.get(k),dict) and obs[k].get('cacheReadTokens') is not None for k in (a,z))
        status='INCOMPARABLE' if not all(compatible[k] for k in (a,z)) else ('COMPARABLE' if complete else 'UNKNOWN')
        delta=obs[z]['cacheReadTokens']-obs[a]['cacheReadTokens'] if status=='COMPARABLE' else None
        pairs[name]={'status':status,'delta':delta}
    overall='INCOMPARABLE' if any(p['status']=='INCOMPARABLE' for p in pairs.values()) else 'UNKNOWN'
    if overall!='INCOMPARABLE' and pairs['AA']['status']=='COMPARABLE':
        overall='CONTROL_UNSTABLE' if pairs['AA']['delta']!=0 else pairs['AB']['status']
    if overall!='COMPARABLE': pairs['AB']['delta']=None
    return dict(plan=plan,comparability=overall,pairs=pairs,unknown=unknown,measurement='provider-reported cache-read token delta; no cost or causality proof')
