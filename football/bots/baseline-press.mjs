// Baseline sparring squad: high press, nearest player hunts the ball, shoot on sight.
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
    const act = { mx: 0, my: 0, kick: false, kickDx: 0, kickDy: 0, kickPower: 0.82, tackle: false };
    if (state.freeze) {
      actions.push(act);
      continue;
    }

    if (p.hasBall) {
      const shotDx = goalX - p.x;
      const shotDy = goalY - p.y;
      const inRange = Math.abs(shotDx) < 280;
      if (inRange) {
        act.kick = true;
        act.kickDx = shotDx;
        act.kickDy = shotDy * 0.35;
        act.kickPower = 0.92;
      } else {
        const drive = toward(p, goalX, goalY + (i - 1) * 18);
        act.mx = drive.mx;
        act.my = drive.my;
        if (Math.abs(p.x - goalX) < 360) {
          act.kick = true;
          act.kickDx = shotDx;
          act.kickDy = shotDy * 0.2;
          act.kickPower = 0.78;
        }
      }
    } else if (i === hunter) {
      const chase = toward(p, ball.x, ball.y);
      act.mx = chase.mx;
      act.my = chase.my;
      const carrier = foes.find((f) => f.hasBall);
      if (carrier && dist(p, carrier) < 28) act.tackle = true;
    } else {
      const laneY = goalY + (i === 0 ? -70 : 70);
      const pressX = attack > 0 ? Math.min(state.cage.width - 80, ball.x + 70) : Math.max(80, ball.x - 70);
      const hold = toward(p, pressX, laneY);
      act.mx = hold.mx;
      act.my = hold.my;
    }
    actions.push(act);
  }
  return { players: actions };
}
