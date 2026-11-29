import json,os,ssl,urllib.request
base='https://10.43.0.1:443'
tok=open('/var/run/secrets/kubernetes.io/serviceaccount/token').read().strip()
ctx=ssl.create_default_context(cafile='/var/run/secrets/kubernetes.io/serviceaccount/ca.crt')
def req(path,method='GET',body=None):
    r=urllib.request.Request(base+path,method=method,data=json.dumps(body).encode() if body else None,
        headers={'Authorization':'Bearer '+tok,'Content-Type':'application/json'})
    return json.load(urllib.request.urlopen(r,context=ctx))
pods=req('/api/v1/namespaces/ocbot2/pods?labelSelector=app%3Dworky')['items']
for p in pods: print('before',p['metadata']['name'])
for p in pods:
    req('/api/v1/namespaces/ocbot2/pods/'+p['metadata']['name'],'DELETE',{'gracePeriodSeconds':0})
    print('deleted',p['metadata']['name'])
