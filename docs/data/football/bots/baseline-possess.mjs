// Baseline sparring squad: keep the ball, short passes, shoot only when close.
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

  const actions = [];
  for (let i = 0; i < 3; i++) {
    const p = me[i];
    const act = { mx: 0, my: 0, kick: false, kickDx: 0, kickDy: 0, kickPower: 0.55, tackle: false };
    if (state.freeze) {
      actions.push(act);
      continue;
    }
    if (p.hasBall) {
      const distGoal = Math.abs(goalX - p.x);
      if (distGoal < 170) {
        act.kick = true;
        act.kickDx = goalX - p.x;
        act.kickDy = (goalY - p.y) * 0.3;
        act.kickPower = 0.8;
      } else {
        let mate = null;
        let best = Infinity;
        for (let j = 0; j < 3; j++) {
          if (j === i) continue;
          const d = dist(p, me[j]);
          if (d > 50 && d < best) {
            best = d;
            mate = me[j];
          }
        }
        if (mate) {
          act.kick = true;
          act.kickDx = mate.x - p.x;
          act.kickDy = mate.y - p.y;
          act.kickPower = 0.5;
        } else {
          const drive = toward(p, goalX, goalY);
          act.mx = drive.mx * 0.7;
          act.my = drive.my * 0.7;
        }
      }
    } else {
      const supportX = attack > 0 ? Math.min(state.cage.width - 80, ball.x + (i - 1) * 40) : Math.max(80, ball.x - (i - 1) * 40);
      const supportY = goalY + (i - 1) * 70;
      const target = dist(p, ball) < 70 ? ball : { x: supportX, y: supportY };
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
