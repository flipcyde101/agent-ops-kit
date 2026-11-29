import json
import pathlib
import subprocess
import sys
import tempfile
import unittest
from test_core import sample
ROOT=pathlib.Path(__file__).resolve().parents[1]
class CliTests(unittest.TestCase):
    def run_input(self,raw):
        with tempfile.TemporaryDirectory(dir=ROOT) as d:
            p=pathlib.Path(d)/'input.json'; p.write_bytes(raw)
            return subprocess.run([sys.executable,'-B',str(ROOT/'prefixtrials.py'),'--input',str(p)],capture_output=True,text=True)
    def test_valid(self):
        r=self.run_input(json.dumps(sample()).encode()); self.assertEqual(r.returncode,0); self.assertEqual(json.loads(r.stdout)['pairs']['AB']['delta'],-8000); self.assertTrue(r.stdout.endswith('\n'))
    def test_invalid_private(self):
        r=self.run_input(b'PRIVATE_SENTINEL'); self.assertEqual(r.returncode,2); self.assertNotIn('PRIVATE_SENTINEL',r.stderr); self.assertEqual(r.stdout,'')
    def test_size(self):
        self.assertEqual(self.run_input(b' '*1048577).returncode,2)
    def test_help_version(self):
        for arg in ['--help','--version']:
            r=subprocess.run([sys.executable,'-B',str(ROOT/'prefixtrials.py'),arg],capture_output=True,text=True); self.assertEqual(r.returncode,0)
