import json,os,re,subprocess,sys,urllib.request
def token():
    out=subprocess.run(['git','remote','-v'],cwd=os.path.dirname(os.path.abspath(__file__))+'/..',capture_output=True,text=True).stdout
    m=re.search(r'x-access-token:([^@]+)@',out)
    return m.group(1)
def api(path,method='GET',body=None):
    req=urllib.request.Request('https://api.github.com/repos/0xf01d/stanze'+path,method=method,
        data=json.dumps(body).encode() if body else None,
        headers={'Authorization':'token '+token(),'Accept':'application/vnd.github+json','Content-Type':'application/json'})
    with urllib.request.urlopen(req) as r: return json.load(r)
if __name__=='__main__':
    cmd=sys.argv[1]
    if cmd=='get': print(json.dumps(api('/issues/'+sys.argv[2]),indent=1)[:4000])
    elif cmd=='issues':
        print(json.dumps([{'n':i['number'],'t':i['title']} for i in api('/issues?state=open&per_page=100')]))
