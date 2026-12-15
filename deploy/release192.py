"""Installed operator-side poller. Never execute code from a polled checkout."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import ssl
import subprocess
import sys
import time
from pathlib import Path
from urllib import parse, request

REPO = 'remmark99/road-demo'
BRANCH = 'codex/autonomy125'
WORKFLOW = '.github/workflows/frontend192.yml'
PACKAGE = 'ghcr.io/remmark99/frontend-192-signed-004'
TARGET = 'tpbmq-AMy7RWIK9FzKDLR'
SHAPE = 'b58c70ebef7311b3337864b1353da62e43dd288b72474f16d2f5e5b17d7887b5'
ORIGIN = 'https://192.168.205.125'
HEX = '[0-9a-f]{64}'


class ImagePolicyError(ValueError):
    pass


def candidate(body, image, pin=SHAPE):
    if not re.fullmatch(re.escape(PACKAGE) + '@sha256:' + HEX, image):
        raise ImagePolicyError('unexpected image')
    lines = list(re.finditer(r'^    image: (?:local/frontend-192|' + re.escape(PACKAGE) + ')@sha256:' + HEX + '$', body, re.M))
    if len(lines) != 1:
        raise ImagePolicyError('unexpected current image')
    i, j = lines[0].span()
    if hashlib.sha256((body[:i] + '    image: <PIN>' + body[j:]).encode()).hexdigest() != pin:
        raise ImagePolicyError('saved stack drift; no writes permitted')
    return body[:i] + '    image: ' + image + body[j:]


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def http(url, headers=None, data=None, ca=None):
    client = request.build_opener(request.ProxyHandler({}), NoRedirect(), request.HTTPSHandler(context=ssl.create_default_context(cafile=ca)))
    req = request.Request(url, headers=headers or {}, data=data)
    return client.open(req, timeout=30)


def panel(method, **fields):
    base = os.environ['FRONTEND192_PANEL'].rstrip('/')
    url = parse.urlsplit(base)
    if url.scheme != 'https' and not (url.scheme == 'http' and url.hostname in ('localhost','127.0.0.1','::1')):
        raise ImagePolicyError('panel requires TLS or loopback')
    headers = {'x-api-key': Path(os.environ['FRONTEND192_KEY_FILE']).read_text().strip(), 'Content-Type':'application/json'}
    fields['composeId'] = TARGET
    endpoint = base + '/api/compose.' + method
    with http(endpoint + ('?' + parse.urlencode(fields) if method == 'one' else ''), headers,
              None if method == 'one' else json.dumps(fields).encode()) as response:
        return json.load(response)


def current():
    d = panel('one')
    expected = dict(composeId=TARGET, appName='frontend-192-004-tj9xnl', serverId='cZ4i9yy69keR6dYFAs-pE', sourceType='raw', composeType='stack', command='', autoDeploy=False, createEnvFile=False, domains=[], mounts=[], serviceNetworks=[])
    if any(d.get(k) != v for k,v in expected.items()) or d.get('env') or d.get('randomize') or d.get('isolatedDeployment') or d.get('composeStatus') != 'done':
        raise ImagePolicyError('target changed or not idle')
    return d


def gh(*args):
    return subprocess.check_output(['gh', *args], text=True,timeout=120).strip()


def github(path):
    return json.loads(gh('api','repos/'+REPO+'/'+path))


def revision():
    return github('git/ref/heads/'+BRANCH)['object']['sha']


def approved(sha):
    if not re.fullmatch('[0-9a-f]{40}',sha): raise ImagePolicyError('invalid revision')
    merges = github('commits/'+sha+'/pulls')
    if not any(p['merged_at'] and p['merge_commit_sha']==sha and p['base']['repo']['full_name']==REPO and p['base']['ref']==BRANCH for p in merges): return False
    runs = github('actions/workflows/frontend192.yml/runs?' + parse.urlencode(dict(event='push',branch=BRANCH,head_sha=sha,per_page=1)))['workflow_runs']
    return bool(runs and runs[0]['conclusion']=='success' and runs[0]['path']==WORKFLOW and runs[0]['head_sha']==sha)


def image_for(sha):
    # The release marker is a lookup key only. Resolve and verify the immutable digest.
    reg = PACKAGE.removeprefix('ghcr.io/')
    with http('https://ghcr.io/token?' + parse.urlencode(dict(service='ghcr.io',scope='repository:'+reg+':pull'))) as r: token=json.load(r)['token']
    with http('https://ghcr.io/v2/'+reg+'/manifests/'+sha, {'Authorization':'Bearer '+token, 'Accept':'application/vnd.oci.image.index.v1+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json,application/vnd.docker.distribution.manifest.list.v2+json'}) as r:
        digest='sha256:'+hashlib.sha256(r.read()).hexdigest()
        if digest != r.headers['Docker-Content-Digest']: raise ImagePolicyError('registry identity mismatch')
    image=PACKAGE+'@'+digest
    gh('attestation','verify','oci://'+image,'--repo',REPO,'--signer-workflow',REPO+'/'+WORKFLOW,'--source-ref','refs/heads/'+BRANCH,'--source-digest',sha,'--deny-self-hosted-runners')
    return image


def live(sha):
    for path in ('/api/map/release-'+sha+'.json','/api/license'):
        with http(ORIGIN+path,ca=os.environ['FRONTEND192_CA']) as r:
            if r.status!=200 or r.headers.get('X-Frontend-Route')!='frontend192-site': raise ImagePolicyError('wrong route')
            payload=json.load(r)
            if (payload.get('valid') is not True if path=='/api/license' else payload!={'revision':sha}): raise ImagePolicyError('wrong release or license')


def once(apply, state):
    sha=revision()
    if not approved(sha):
        print('No successful release for merged tip',sha); return
    image=image_for(sha)
    d=current(); body=candidate(d['composeFile'],image)
    if not apply: print('Verified candidate',sha,image); return
    if body==d['composeFile']: live(sha); return
    if revision()!=sha: raise ImagePolicyError('superseded before release')
    # No CAS in this Dokploy version. Require one writer, including manual releases.
    with (state/'pending').open('x') as f:
        json.dump(dict(sha=sha,image=image,previous=d['composeFile']),f); f.flush(); os.fsync(f.fileno())
    panel('update',composeFile=body)
    if current()['composeFile'] != body: raise ImagePolicyError('saved stack mismatch')
    title='Frontend 192 '+sha+' '+str(time.time_ns())
    panel('deploy',title=title,freshVolumes=False)
    for _ in range(90):
        time.sleep(4)
        rows=[r for r in panel('one')['deployments'] if r['title']==title]
        if len(rows)==1 and rows[0]['status']=='done': break
        if any(r['status']=='error' for r in rows): raise ImagePolicyError('deployment failed')
    else: raise TimeoutError('deployment not confirmed')
    for _ in range(30):
        try: live(sha); break
        except (ValueError,OSError): time.sleep(3)
    else: raise ImagePolicyError('live release not confirmed')
    (state/'pending').rename(state/('accepted-'+sha+'-'+str(time.time_ns())))
    print('Accepted',sha,image)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--apply',action='store_true'); args=parser.parse_args()
    state=Path(os.environ['FRONTEND192_STATE']); os.umask(0o077)
    with (state/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if (state/'pending').exists(): sys.exit('previous release unresolved; see runbook')
        once(args.apply,state)
