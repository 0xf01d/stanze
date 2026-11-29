import sys
sys.path.insert(0,'helpers')
from gh import api
notes={
 160:'Closed by 97f1032: a room made by typing its name takes the kind picked in the lobby, and the browser records that it has been inside the name so a later join asks for no kind at all.',
 62:'Closed by 97f1032: the waiting room is the server\'s record. A join frame carries the seat (right and door), the page applies it before first paint, and the README no longer claims an enforcement that was not there.',
 54:'Closed by 97f1032: the client net-line gate is gone, replaced by per-file, per-function and complexity limits (with the debt capped) and the real checks behind them.',
}
for n,body in notes.items():
    api('/issues/%s/comments'%n,'POST',{'body':body})
    api('/issues/%s'%n,'PATCH',{'state':'closed'})
    print(n,'closed')
