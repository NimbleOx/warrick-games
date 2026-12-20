# Keep Away

A bat-and-ball siege for two to four players. Each has a brick keep in one corner of a square arena and a paddle that slides round it on a quarter circle. Balls bounce off the walls and the paddles; one that gets past a paddle breaks a brick, and one that reaches the core behind the bricks brings the keep down. Last keep standing wins the round.

Read `README.md` for how it plays, how it's built and how to run it; this file is the rules and design the code keeps to.

## Rules for v1

- 2–4 players online, each on their own device. Two players take opposite corners; three take the first three.
- A keep is a core tucked into the corner with one ring of 7 bricks round it. A ball breaks the brick it hits and bounces off. A ball that hits the core fells the keep.
- A paddle only stops balls on their way in. A ball behind it flies out through it.
- Where a ball meets the paddle steers it (up to 30° at the tip), and it always leaves within 70° of straight out.
- Catch: hold, and the next ball to reach the paddle sticks for up to 1.2 seconds; let go and it flies straight out from the paddle, fast and "hot". A hot ball's first brick takes its neighbours with it (up to three bricks). Then the catch recharges for 2 seconds. One ball per paddle.
- One ball to start, one more every 8 seconds up to the host's setting (default 3), and one more for each keep that falls. The slowest any ball goes rises through the round.
- Paddles shrink from 0:40 to nothing at 1:40. At 2:00 the keep with the most bricks takes the round; level is a draw and nobody scores.
- Scoring: 1 for the round. First to the target (host picks; default 3) wins the match. The game-over table also shows keeps felled and bricks broken, credited to whoever's paddle the ball last left. Breaking your own doesn't count.
- A player who leaves mid-match loses their keep and their rounds. With one player left the match ends.
- Seats move round one corner every round (see Balance in the README).
- CPU players at three levels.
- Not in v1: a fallen player's ghost paddle, power-ups, teams (2 v 2 on a diagonal), more than one ring of bricks.

## Design notes

- Everything the simulation does is in a corner's own units: the corner is the origin, both axes run into the arena. `cornerX`, `cornerY` and `cornerHeading` mirror a point or heading into that frame and back (each is its own inverse). Write a rule once for a corner and all four play the same; `test/sim.test.ts` checks that.
- Angles are integers, 3600 to the turn, and index the `COS`/`SIN` tables. Positions are multiples of 1/16. Keep it that way: a frame must carry the world exactly, because browsers step it forward and have to land where the room does. Anything new in the world goes in `WorldSnapshot`, in `packWorld`/`unpackWorld`, and nowhere else.
- The room sends the whole world every tick. There are no events on the wire: the client works out what broke or fell by comparing what it draws from one frame to the next, and takes bounce sounds from its own stepping. A message that needs the round's setup (`round`) follows a `state` message carrying it.
- Input is a target angle and a catch flag, never keys. Keyboard, mouse and touch all end up as a target; the room and the client both move the paddle with `movePaddle`.
- The client keeps its own paddle's angle by tick and replays it into newer frames. Read the paddle with `NetRound.angleAt(now)`, not from the last frame drawn: a hidden tab doesn't draw.
- Nothing waits on an animation. The HUD, banners and sounds follow state; the canvas is only a picture of it.
- Every limit is on screen: the catch meter says ready, holding or recharging; the clock turns red and says so when paddles shrink and when they're gone; the status line says why you're watching.
- `rival()` in the CPU breaks ties starting from the seat after its own. Breaking them from seat 0 made the low corners everyone's target and cost them a third of their wins.
- Tune with `npm run sim`, a few hundred rounds a line-up, never by watching one. Tests that play whole rounds pin their seeds and check ranges, not winners.
