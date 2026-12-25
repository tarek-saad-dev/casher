#!/usr/bin/env python3
import os, pathlib, subprocess, tempfile, re
wf=pathlib.Path('.github/workflows/drvo-production-migration.yml').read_text()
def block(start,end):
    x=wf.split('      - name: '+start+'\n',1)[1].split('      - name: '+end+'\n',1)[0]
    return '\n'.join(line[10:] for line in x.split('        run: |\n',1)[1].splitlines() if line.strip())+'\n'
cfg=block('Configure SSH','Verify accounting recovery receipt access before source staging')
pre=block('Verify accounting recovery receipt access before source staging','Stage exact approved source on VPS')
for s in (cfg,pre):subprocess.run(['bash','-n'],input=s,text=True,check=True)
target='7e9cafc9a722f110390d77b521200c85b7e80e95'
digest='518425a64bee20e3286b3d8d405678250c19ac8b9b74c27faffbfec79b0d0831'
with tempfile.TemporaryDirectory() as temp:
    home=pathlib.Path(temp)
    env={**os.environ,'HOME':temp,'VPS_HOST':'fixture.invalid','VPS_SSH_KEY':'fixture-dummy','VPS_KNOWN_HOSTS':'','TARGET_SHA':target,'ACCOUNTING_MANIFEST_DIGEST':digest}
    def run(s,e):return subprocess.run(['bash','-e'],input=s,text=True,env=e,capture_output=True)
    assert run(cfg,env).returncode==0
    line=(home/'.ssh/known_hosts').read_text().strip()
    assert re.fullmatch(r'fixture\.invalid ssh-ed25519 [A-Za-z0-9+/=]+',line)
    assert (home/'.ssh/known_hosts').stat().st_mode&0o777==0o600
    assert run(cfg,{**env,'TARGET_SHA':'0'*40}).returncode!=0
    assert run(cfg,{**env,'ACCOUNTING_MANIFEST_DIGEST':'0'*64}).returncode!=0
    assert run(cfg,{**env,'VPS_HOST':'bad host'}).returncode!=0
    assert run(cfg,{**env,'VPS_KNOWN_HOSTS':line,'TARGET_SHA':'0'*40}).returncode==0
    assert (home/'.ssh/known_hosts').read_text()==line+'\n'
    mock=home/'bin';mock.mkdir()
    ssh=mock/'ssh';ssh.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/args"\n');ssh.chmod(0o700)
    ref='casher-accounting-'+'a'*32+'.bak:sha256:'+'c'*64
    receipt='sha256:'+'b'*64
    e={**env,'PATH':str(mock)+':'+env['PATH'],'VPS_USER':'fixture','BACKUP_REFERENCE':ref,'RESTORE_VERIFIED_REFERENCE':receipt}
    assert run(pre,e).returncode==0
    args=(home/'args').read_text()
    assert 'StrictHostKeyChecking=yes' in args and 'test $(id -u) -eq 0' in args and ('/var/lib/drvo-casher-recovery/casher-accounting-'+'a'*32+'.receipt.json') in args and 'b'*64 in args
    (home/'args').unlink()
    assert run(pre,{**e,'BACKUP_REFERENCE':ref+';bad'}).returncode!=0
    assert not (home/'args').exists()
    assert run(pre,{**e,'RESTORE_VERIFIED_REFERENCE':'sha256:bad'}).returncode!=0
    assert not (home/'args').exists()
print('CASHER_ACCOUNTING_PINNED_HOST_FALLBACK_FIXTURE=PASS')
