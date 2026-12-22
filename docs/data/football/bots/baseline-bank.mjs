// Baseline sparring squad: look for wall-bank shot angles before shooting.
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
    const act = { mx: 0, my: 0, kick: false, kickDx: 0, kickDy: 0, kickPower: 0.8, tackle: false };
    if (state.freeze) {
      actions.push(act);
      continue;
    }
    if (p.hasBall) {
      const distGoal = Math.abs(goalX - p.x);
      const wide = Math.abs(p.y - goalY) > 70;
      if (distGoal < 300 && wide) {
        const wallY = p.y < goalY ? 18 : state.cage.height - 18;
        act.kick = true;
        act.kickDx = goalX - p.x;
        act.kickDy = wallY - p.y;
        act.kickPower = 0.9;
      } else if (distGoal < 220) {
        act.kick = true;
        act.kickDx = goalX - p.x;
        act.kickDy = (goalY - p.y) * 0.2;
        act.kickPower = 0.88;
      } else {
        const drive = toward(p, goalX, p.y < goalY ? 90 : state.cage.height - 90);
        act.mx = drive.mx;
        act.my = drive.my;
      }
    } else if (i === hunter) {
      const chase = toward(p, ball.x, ball.y);
      act.mx = chase.mx;
      act.my = chase.my;
      const carrier = foes.find((f) => f.hasBall);
      if (carrier && dist(p, carrier) < 28) act.tackle = true;
    } else {
      const hold = toward(p, attack > 0 ? Math.min(state.cage.width - 70, ball.x + 50) : Math.max(70, ball.x - 50), i === 0 ? 100 : state.cage.height - 100);
      act.mx = hold.mx;
      act.my = hold.my;
    }
    actions.push(act);
  }
  return { players: actions };
}
