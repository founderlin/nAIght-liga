// Baseline sparring squad: one sweeper stays home, two attackers pass then shoot.
export function decide(state) {
  const me = state.self.players;
  const foes = state.opponents.players;
  const ball = state.ball;
  const attack = state.self.attackDir;
  const goalX = attack > 0 ? state.cage.width : 0;
  const ownGoalX = attack > 0 ? 0 : state.cage.width;
  const goalY = state.cage.goalY;

  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  function toward(from, tx, ty) {
    const dx = tx - from.x;
    const dy = ty - from.y;
    const len = Math.hypot(dx, dy) || 1;
    return { mx: dx / len, my: dy / len };
  }

  const sweeper = 1;
  const actions = [];
  for (let i = 0; i < 3; i++) {
    const p = me[i];
    const act = { mx: 0, my: 0, kick: false, kickDx: 0, kickDy: 0, kickPower: 0.7, tackle: false };
    if (state.freeze) {
      actions.push(act);
      continue;
    }

    if (p.hasBall) {
      const distGoal = Math.abs(goalX - p.x);
      if (distGoal < 240) {
        act.kick = true;
        act.kickDx = goalX - p.x;
        act.kickDy = (goalY - p.y) * 0.25;
        act.kickPower = 0.88;
      } else {
        let mate = null;
        let best = -Infinity;
        for (let j = 0; j < 3; j++) {
          if (j === i) continue;
          const progress = attack > 0 ? me[j].x : state.cage.width - me[j].x;
          if (progress > best) {
            best = progress;
            mate = me[j];
          }
        }
        if (mate && dist(p, mate) > 70 && dist(p, mate) < 260) {
          act.kick = true;
          act.kickDx = mate.x - p.x;
          act.kickDy = mate.y - p.y;
          act.kickPower = 0.62;
        } else {
          const drive = toward(p, goalX, goalY + (i - 1) * 24);
          act.mx = drive.mx;
          act.my = drive.my;
        }
      }
    } else if (i === sweeper) {
      const holdX = ownGoalX + attack * 120;
      const hold = toward(p, holdX, goalY + (ball.y - goalY) * 0.25);
      act.mx = hold.mx * 0.85;
      act.my = hold.my * 0.85;
      if (dist(p, ball) < 34) {
        const chase = toward(p, ball.x, ball.y);
        act.mx = chase.mx;
        act.my = chase.my;
      }
      const carrier = foes.find((f) => f.hasBall);
      if (carrier && dist(p, carrier) < 26) act.tackle = true;
    } else {
      const supportX = attack > 0 ? Math.min(state.cage.width - 90, ball.x + 90) : Math.max(90, ball.x - 90);
      const supportY = i === 0 ? goalY - 80 : goalY + 80;
      const target = dist(p, ball) < 90 ? ball : { x: supportX, y: supportY };
      const move = toward(p, target.x, target.y);
      act.mx = move.mx;
      act.my = move.my;
      const carrier = foes.find((f) => f.hasBall);
      if (carrier && dist(p, carrier) < 26) act.tackle = true;
    }
    actions.push(act);
  }
  return { players: actions };
}
