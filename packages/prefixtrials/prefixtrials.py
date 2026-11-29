"""PrefixTrials command line interface."""
import argparse
import json
import sys
from prefixtrials_core import evaluate_trial

class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, 'Invalid command line\n')

def main():
    p=Parser(description='Plan offline prompt-cache experiments')
    p.add_argument('--version',action='version',version='0.1.0')
    p.add_argument('--input',required=True)
    args=p.parse_args()
    try:
        with open(args.input,'rb') as f: raw=f.read(1048577)
        if len(raw)>1048576: raise ValueError()
        data=json.loads(raw.decode('utf-8'),parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
        result=evaluate_trial(data)
    except (ValueError,UnicodeError,OSError,RecursionError):
        print('Invalid input',file=sys.stderr); return 2
    except Exception:
        print('Unexpected runtime failure',file=sys.stderr); return 1
    print(json.dumps(result,sort_keys=True,separators=(',',':')))
    return 0

if __name__=='__main__': sys.exit(main())
