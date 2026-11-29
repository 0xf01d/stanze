import sys
sys.path.insert(0,"helpers")
from gh import api
B50="The 1 euro filter is already in main: `OneEuro` in `client/src/positions.ts` with MIN_CUTOFF / BETA / D_CUTOFF, stepped by `posAt`, snapped when a pair is not talking, and `remotePoints` still hands back the unfiltered frame. What is missing is only the synthetic frame-series unit test this issue asks for. Keeping it open for that test alone."
api("/issues/50/comments","POST",{"body":B50})
print("ok")
