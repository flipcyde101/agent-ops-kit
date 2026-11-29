import unittest
from prefixtrials_core import evaluate_trial

def sample():
    b=dict(provider='synthetic',model='m',phase='warm',intervalMs=10,toolOrder=['a','b'])
    obs={k:dict(b,promptTokens=9000,cacheReadTokens=8000) for k in ['AA1','AA2','AB1','AB2']}
    obs['AB2'].update(toolOrder=['b','a'],cacheReadTokens=0)
    return dict(schemaVersion=1,baseline=b,factor='toolOrder',variantOrder=['b','a'],observations=obs)

class CoreTests(unittest.TestCase):
    def test_delta(self):
        r=evaluate_trial(sample()); self.assertEqual(r['pairs']['AB']['delta'],-8000)
    def test_unknown(self):
        d=sample(); d['observations']['AB2']['cacheReadTokens']=None
        self.assertEqual(evaluate_trial(d)['pairs']['AB']['status'],'UNKNOWN')
    def test_missing(self):
        d=sample(); del d['observations']['AB2']['cacheReadTokens']
        self.assertEqual(evaluate_trial(d)['pairs']['AB']['status'],'UNKNOWN')
    def test_mismatch(self):
        d=sample(); d['observations']['AB2']['model']='other'
        self.assertEqual(evaluate_trial(d)['comparability'],'INCOMPARABLE')
    def test_unstable(self):
        d=sample(); d['observations']['AA2']['cacheReadTokens']=1
        r=evaluate_trial(d); self.assertEqual(r['comparability'],'CONTROL_UNSTABLE'); self.assertIsNone(r['pairs']['AB']['delta'])
    def test_invalid(self):
        for change in ['duplicate','factor','negative','excess']:
            d=sample()
            if change=='duplicate': d['variantOrder']=['a','a']
            if change=='factor': d['factor']='model'
            if change=='negative': d['observations']['AA1']['cacheReadTokens']=-1
            if change=='excess': d['observations']['AA1']['cacheReadTokens']=10000
            with self.assertRaises(ValueError): evaluate_trial(d)
