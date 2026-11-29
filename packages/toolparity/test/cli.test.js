import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
const run=(...a)=>spawnSync(process.execPath,['bin/toolparity.js',...a],{encoding:'utf8'});
test('actual CLI fixture, help, version and usage',()=>{const r=run('--input','fixtures/demo.json');assert.equal(r.status,0);assert.equal(JSON.parse(r.stdout).state,'MATCH');assert.ok(r.stdout.endsWith('\n'));assert.equal(run('--help').status,0);assert.equal(run('--version').stdout.trim(),'0.1.0');assert.equal(run().status,2);});
test('malformed, oversize and invalid UTF-8 are private',()=>{const dir=mkdtempSync(join(process.cwd(),'.test-'));try{for(const data of ['secret-marker',Buffer.alloc(1048577,32),Buffer.from([255])]){const path=join(dir,'input');writeFileSync(path,data);const r=run('--input',path);assert.equal(r.status,2);assert.equal(r.stdout,'');assert.equal(r.stderr,'Invalid input or usage.\n');}}finally{rmSync(dir,{recursive:true});}});
