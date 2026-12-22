// Baseline sparring squad: rotate the ball hunter by slot and keep a balanced shape.
export function decide(state) {
  const me = state.self.players;
  const foes = state.opponents.players;
  const ball = state.ball;
  const attack = state.self.attackDir;
  const goalX = attack > 0 ? state.cage.width : 0;
  const ownGoalX = attack > 0 ? 0 : state.cage.width;
  const goalY = state.cage.goalY;
  const rotateHunter = state.tick % 90 < 30 ? 0 : state.tick % 90 < 60 ? 1 : 2;

  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  function toward(from, tx, ty) {
    const dx = tx - from.x;
    const dy = ty - from.y;
    const len = Math.hypot(dx, dy) || 1;
    return { mx: dx / len, my: dy / len };
  }

  let nearest = 0;
  let nearestD = Infinity;
  for (let i = 0; i < 3; i++) {
    const d = dist(me[i], ball);
    if (d < nearestD) {
      nearestD = d;
      nearest = i;
    }
  }
  const hunter = nearestD < 110 ? nearest : rotateHunter;

  const actions = [];
  for (let i = 0; i < 3; i++) {
    const p = me[i];
    const act = { mx: 0, my: 0, kick: false, kickDx: 0, kickDy: 0, kickPower: 0.78, tackle: false };
    if (state.freeze) {
      actions.push(act);
      continue;
    }
    if (p.hasBall) {
      const distGoal = Math.abs(goalX - p.x);
      if (distGoal < 300) {
        act.kick = true;
        act.kickDx = goalX - p.x;
        act.kickDy = goalY - p.y;
        act.kickPower = 0.9;
      } else {
        const mate = me[(rotateHunter + 1) % 3] === p ? me[(i + 1) % 3] : me[rotateHunter];
        const receiver = mate && mate !== p ? mate : me[(i + 1) % 3];
        if (distGoal > 380 && dist(p, receiver) > 55 && dist(p, receiver) < 220) {
          act.kick = true;
          act.kickDx = receiver.x - p.x;
          act.kickDy = receiver.y - p.y;
          act.kickPower = 0.62;
        } else {
          const drive = toward(p, goalX, goalY + (i - 1) * 20);
          act.mx = drive.mx;
          act.my = drive.my;
        }
      }
    } else if (i === hunter || dist(p, ball) < 36) {
      const chase = toward(p, ball.x, ball.y);
      act.mx = chase.mx;
      act.my = chase.my;
      const carrier = foes.find((f) => f.hasBall);
      if (carrier && dist(p, carrier) < 27) act.tackle = true;
    } else if (i === 1) {
      const hold = toward(p, ownGoalX + attack * 150, goalY);
      act.mx = hold.mx * 0.85;
      act.my = hold.my * 0.85;
    } else {
      const hold = toward(p, attack > 0 ? Math.min(state.cage.width - 80, ball.x + 70) : Math.max(80, ball.x - 70), i === 0 ? goalY - 86 : goalY + 86);
      act.mx = hold.mx;
      act.my = hold.my;
    }
    actions.push(act);
  }
  return { players: actions };
}
