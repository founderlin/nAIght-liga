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
    const act = { mx: 0, my: 0, kick: false, kickDx: 0, kickDy: 0, kickPower: 0.84, tackle: false };
    if (state.freeze) {
      actions.push(act);
      continue;
    }
    if (p.hasBall) {
      const distGoal = Math.abs(goalX - p.x);
      const wide = Math.abs(p.y - goalY) > 58;
        const wallY = p.y < goalY ? 36 : state.cage.height - 36;
      if (distGoal < 340 && wide) {
        act.kick = true;
        act.kickDx = goalX - p.x;
        act.kickDy = wallY - p.y;
        act.kickPower = 0.92;
      } else if (distGoal < 230) {
        act.kick = true;
        act.kickDx = goalX - p.x;
        act.kickDy = (goalY - p.y) * 0.18;
        act.kickPower = 0.9;
      } else {
        const wingY = p.y < goalY ? 86 : state.cage.height - 86;
        const drive = toward(p, goalX - attack * 40, wingY);
        act.mx = drive.mx;
        act.my = drive.my;
        if (distGoal < 420 && wide) {
          act.kick = true;
          act.kickDx = goalX - p.x;
          act.kickDy = wallY - p.y;
          act.kickPower = 0.88;
        }
      }
    } else if (i === hunter) {
      const chase = toward(p, ball.x, ball.y);
      act.mx = chase.mx;
      act.my = chase.my;
      const carrier = foes.find((f) => f.hasBall);
      if (carrier && dist(p, carrier) < 28) act.tackle = true;
    } else {
      const holdY = i === 0 ? 96 : state.cage.height - 96;
      const holdX = attack > 0 ? Math.min(state.cage.width - 80, ball.x + 70) : Math.max(80, ball.x - 70);
      const hold = toward(p, holdX, holdY);
      act.mx = hold.mx;
      act.my = hold.my;
      const carrier = foes.find((f) => f.hasBall);
      if (carrier && dist(p, carrier) < 26) act.tackle = true;
    }
    actions.push(act);
  }
  return { players: actions };
}
