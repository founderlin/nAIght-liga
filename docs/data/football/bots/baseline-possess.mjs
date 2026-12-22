// Baseline sparring squad: keep the ball, short pass, shoot only when close.
export function decide(state) {
  const me = state.self.players;
  const foes = state.opponents.players;
  const ball = state.ball;
  const attack = state.self.attackDir;
  const goalX = attack > 0 ? state.cage.width : 0;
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

  let hunter = 0;
  let hunterD = Infinity;
  for (let i = 0; i < 3; i++) {
    const d = dist(me[i], ball);
    if (d < hunterD) {
      hunterD = d;
      hunter = i;
    }
  }

  const actions = [];
  for (let i = 0; i < 3; i++) {
    const p = me[i];
    const act = { mx: 0, my: 0, kick: false, kickDx: 0, kickDy: 0, kickPower: 0.58, tackle: false };
    if (state.freeze) {
      actions.push(act);
      continue;
    }
    if (p.hasBall) {
      const distGoal = Math.abs(goalX - p.x);
      if (distGoal < 168) {
        act.kick = true;
        act.kickDx = goalX - p.x;
        act.kickDy = (goalY - p.y) * 0.28;
        act.kickPower = 0.8;
      } else {
        let mate = null;
        let best = -Infinity;
        for (let j = 0; j < 3; j++) {
          if (j === i) continue;
          const d = dist(p, me[j]);
          const progress = attack > 0 ? me[j].x - p.x : p.x - me[j].x;
          if (d > 48 && d < 240) {
            const score = progress * 1.4 - Math.abs(me[j].y - goalY) * 0.15;
            if (score > best) {
              best = score;
              mate = me[j];
            }
          }
        }
        if (mate && best > -20) {
          act.kick = true;
          act.kickDx = mate.x - p.x;
          act.kickDy = mate.y - p.y;
          act.kickPower = 0.5; // short pass
        } else {
          const drive = toward(p, goalX, goalY + (i - 1) * 22);
          act.mx = drive.mx;
          act.my = drive.my;
        }
      }
    } else if (i === hunter) {
      const chase = toward(p, ball.x, ball.y);
      act.mx = chase.mx * 0.86;
      act.my = chase.my * 0.86;
      const carrier = foes.find((f) => f.hasBall);
      if (carrier && dist(p, carrier) < 26) act.tackle = true;
    } else {
      const supportX = attack > 0 ? Math.min(state.cage.width - 90, ball.x + 70) : Math.max(90, ball.x - 70);
      const supportY = goalY + (i === 0 ? -78 : 78);
      const move = toward(p, supportX, supportY);
      act.mx = move.mx * 0.9;
      act.my = move.my * 0.9;
      const carrier = foes.find((f) => f.hasBall);
      if (carrier && dist(p, carrier) < 26) act.tackle = true;
    }
    actions.push(act);
  }
  return { players: actions };
}
