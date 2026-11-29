import sys
sys.path.insert(0,'helpers')
from gh import api
api('/issues/36/comments','POST',{'body':': this is the virtual background already delivered by #33, listed twice in the gap document. Closing as a duplicate so the remaining gap list is real.'})
api('/issues/36','PATCH',{'state':'closed','state_reason':'not_planned'})
api('/issues/50/comments','POST',{'body':'The 1 euro filter is already in main:  in  with MIN_CUTOFF/BETA/D_CUTOFF, stepped by , snapped when a pair is not talking, and  still returns the unfiltered frame. What is missing is only the synthetic frame-series unit test the issue asks for. Keeping this open for that test alone.'})
print('done')
