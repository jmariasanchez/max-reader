---------------------------- MODULE Publish ----------------------------
EXTENDS Naturals

\* Two independent reader processes can target the same pathname. Each has a
\* private temporary file. An unrelated process may create the destination.
Workers == {"readerA", "readerB"}
VARIABLES phase, temp, cancelled, destination
vars == <<phase, temp, cancelled, destination>>
Terminal == {"saved", "aborted"}

Init == /\ phase = [i \in Workers |-> "start"]
        /\ temp = [i \in Workers |-> "absent"]
        /\ cancelled = {}
        /\ destination \in {"absent", "external"}

Advance(i, before, after, file) ==
    /\ phase[i] = before /\ i \notin cancelled
    /\ phase' = [phase EXCEPT ![i] = after]
    /\ temp' = [temp EXCEPT ![i] = file]
    /\ UNCHANGED <<destination, cancelled>>

Cancel(i) == /\ phase[i] \notin Terminal /\ i \notin cancelled
             /\ cancelled' = cancelled \cup {i}
             /\ UNCHANGED <<phase, temp, destination>>

\* Covers read, render, encoder and save errors, plus observed cancellation.
Abort(i) == /\ phase[i] \notin Terminal
            /\ phase' = [phase EXCEPT ![i] = "aborted"]
            /\ temp' = [temp EXCEPT ![i] = "absent"]
            /\ UNCHANGED <<destination, cancelled>>

\* Once the final cancellation check passes the OS operation may still win
\* against a late cancel. It must never replace an existing destination.
PublishFile(i) == /\ phase[i] = "committing" /\ destination = "absent"
                  /\ destination' = i
                  /\ phase' = [phase EXCEPT ![i] = "saved"]
                  /\ temp' = [temp EXCEPT ![i] = "absent"]
                  /\ UNCHANGED cancelled

Step(i) == \/ /\ destination = "absent"
              /\ Advance(i, "start", "writing", "partial")
           \/ Advance(i, "writing", "finished", "complete")
           \/ Advance(i, "finished", "committing", temp[i])
           \/ PublishFile(i) \/ Cancel(i) \/ Abort(i)

Next == \/ \E i \in Workers : Step(i)
        \/ /\ destination = "absent" /\ destination' = "external"
           /\ UNCHANGED <<phase, temp, cancelled>>
        \/ /\ \A i \in Workers : phase[i] \in Terminal
           /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars
Ownership == \A i \in Workers :
    /\ (phase[i] = "saved") = (destination = i)
    /\ phase[i] \in Terminal => temp[i] = "absent"

Safety == [][
    /\ destination # "absent" => UNCHANGED destination
    /\ \A i \in Workers :
         /\ (destination' = i /\ destination # i) => temp[i] = "complete"
         /\ (i \in cancelled /\ phase[i] \notin {"committing", "saved"})
              => phase'[i] \notin {"committing", "saved"}
]_vars
=============================================================================
