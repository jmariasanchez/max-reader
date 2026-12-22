--------------------------- MODULE Transport ---------------------------
EXTENDS Naturals
CONSTANTS MaxLen, MaxToken
VARIABLES len, pos, mode, token, event
player == <<len, pos, mode, token>>
vars == <<player, event>>
Lengths == 0..MaxLen
Targets == 0..(MaxLen + 1)
Last(n) == IF n = 0 THEN 0 ELSE n - 1
Clamp(n,i) == IF i < n THEN i ELSE Last(n)
Init == /\ len \in Lengths
        /\ pos \in 0..Last(len)
        /\ mode = "Idle"
        /\ token = 0
        /\ event = <<"Init",0>>

Play == /\ event' = <<"Play",0>>
        /\ IF len = 0 \/ mode = "Playing" THEN UNCHANGED player
           ELSE /\ len' = len
                /\ mode' = "Playing"
                /\ pos' = IF mode = "Ended" THEN 0 ELSE pos
                /\ token' = IF mode = "Paused" THEN token ELSE token + 1
Pause == /\ event' = <<"Pause",0>>
         /\ UNCHANGED <<len,pos,token>>
         /\ mode' = IF mode = "Playing" THEN "Paused" ELSE mode
Stop == /\ event' = <<"Stop",0>>
        /\ UNCHANGED <<len,pos>>
        /\ mode' = "Idle"
        /\ token' = token + 1
Seek(i) == /\ event' = <<"Seek",i>>
           /\ len' = len
           /\ pos' = Clamp(len,i)
           /\ mode' = IF mode = "Ended" THEN "Idle" ELSE mode
           /\ token' = token + 1
Load(n,i) == /\ event' = <<"Load",i>>
             /\ len' = n
             /\ pos' = Clamp(n,i)
             /\ mode' = "Idle"
             /\ token' = token + 1
Finish(t) == /\ event' = <<"Finish",t>>
             /\ IF mode = "Playing" /\ t = token
                THEN /\ len' = len
                     /\ token' = token + 1
                     /\ IF pos + 1 = len
                        THEN pos' = pos /\ mode' = "Ended"
                        ELSE pos' = pos + 1 /\ mode' = "Playing"
                ELSE UNCHANGED player
Next == /\ \/ Play \/ Pause \/ Stop
           \/ \E i \in Targets : Seek(i) \/ (\E n \in Lengths : Load(n,i))
           \/ \E t \in 0..token : Finish(t)
        /\ token' <= MaxToken
Spec == Init /\ [][Next]_vars

Bounds == /\ len \in Lengths /\ pos \in 0..Last(len)
          /\ token \in 0..MaxToken
          /\ mode \in {"Idle","Paused","Playing","Ended"}
          /\ len = 0 => mode = "Idle"
          /\ mode = "Ended" => pos + 1 = len

\* event records the incoming command so properties distinguish callbacks
\* from user actions even when both would move to the same phrase.
Safety == [][
  LET op == event'[1]
      arg == event'[2]
  IN /\ token' >= token
     /\ op \in {"Load","Seek","Stop"} => token' > token
     /\ op \in {"Load","Stop"} => mode' = "Idle"
     /\ op # "Load" => len' = len
     /\ op \in {"Load","Seek"} => pos' = Clamp(len',arg)
     /\ op = "Stop" => pos' = pos
     /\ op = "Seek" /\ mode \in {"Paused","Playing"} => mode' = mode
     /\ op = "Pause" /\ mode = "Playing" =>
           player' = <<len,pos,"Paused",token>>
     /\ op = "Play" /\ mode = "Paused" =>
           player' = <<len,pos,"Playing",token>>
     /\ op = "Play" /\ mode \in {"Idle","Ended"} /\ len > 0 =>
           mode' = "Playing" /\ token' > token /\ (mode = "Ended" => pos' = 0)
     /\ op = "Finish" =>
           IF arg # token \/ mode # "Playing" THEN UNCHANGED player
           ELSE /\ token' > token
                /\ (mode' = "Ended") = (pos = Last(len))
                /\ pos' = Clamp(len,pos + 1)
                /\ mode' \in {"Playing","Ended"}
]_vars
=============================================================================
