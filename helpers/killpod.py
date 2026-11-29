import sys
sys.path.insert(0,'/opt/data/skills/software-development/in-cluster-deploy/scripts')
import pod_exec
st, body = pod_exec.api('/api/v1/namespaces/%s/pods/%s' % (pod_exec.NS, sys.argv[1]), 'DELETE', {'gracePeriodSeconds':0})
print(st, body[:200])
