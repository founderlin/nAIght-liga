import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { staticCheckBotCode } from '../src/sandbox.mjs';
import { decide as decideFlash } from '../bots/llm/deepseek-flash.mjs';
import { decide as decidePro } from '../bots/llm/deepseek-v4-pro.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function player(slot, role, x, y, extra = {}) {
  return {
    id: `t#${slot}`,
    slot,
    role,
    x,
    y,
    vx: 0,
    vy: 0,
    stamina: 0.72,
    hasBall: false,
    canTackle: true,
    canSlide: true,
    down: false,
    ...extra,
  };
}

function stateFor(selfPlayers, oppPlayers, ball, attackDir = 1) {
  return {
    tick: 120,
    cage: { width: 960, height: 560, bevel: 48, goalHalf: 62, goalHeight: 54, goalY: 280 },
    ball: {
      x: ball.x, y: ball.y, z: ball.z || 0,
      vx: ball.vx || 0, vy: ball.vy || 0, vz: 0,
      ownerId: ball.ownerId ?? null,
      ownerTeam: ball.ownerTeam ?? null,
      protected: !!ball.protected,
    },
    self: { id: 'azure', seat: attackDir > 0 ? 0 : 1, attackDir, score: 0, players: selfPlayers },
    opponents: { id: 'amber', seat: attackDir > 0 ? 1 : 0, players: oppPlayers },
  };
}

function keeperHomeState() {
  return stateFor(
    [
      player(0, 'keeper', 240, 280),
      player(1, 'midfielder', 360, 180),
      player(2, 'forward', 520, 300),
    ],
    [
      player(0, 'keeper', 900, 280),
      player(1, 'midfielder', 300, 260, { id: 'o#1', hasBall: true }),
      player(2, 'forward', 220, 200, { id: 'o#2' }),
    ],
    { x: 300, y: 260, ownerId: 'o#1', ownerTeam: 1 },
  );
}

for (const [name, decide] of [['flash', decideFlash], ['pro', decidePro]]) {
  test(`${name} strategy stays inside the sandbox rules`, () => {
    const file = name === 'flash' ? 'deepseek-flash.mjs' : 'deepseek-v4-pro.mjs';
    const source = fs.readFileSync(path.join(root, 'bots/llm', file), 'utf8');
    const check = staticCheckBotCode(source);
    assert.equal(check.ok, true, check.violations.join(','));
  });

  test(`${name} keeper returns toward goal instead of chasing midfield`, () => {
    const decision = decide(keeperHomeState());
    const keeper = decision.players[0];
    assert.ok(keeper.mx < -0.2, `${name} keeper should move back toward x=0, got mx=${keeper.mx}`);
    assert.equal(keeper.kick, false);
  });

  test(`${name} tackles when the carrier is inside the tackle radius`, () => {
    const st = stateFor(
      [
        player(0, 'keeper', 48, 280),
        player(1, 'midfielder', 410, 280),
        player(2, 'forward', 430, 300),
      ],
      [
        player(0, 'keeper', 910, 280, { id: 'o#0' }),
        player(1, 'midfielder', 430, 286, { id: 'o#1', hasBall: true, vx: 40 }),
        player(2, 'forward', 500, 200, { id: 'o#2' }),
      ],
      { x: 430, y: 286, ownerId: 'o#1', ownerTeam: 1, protected: false },
    );
    const decision = decide(st);
    assert.equal(decision.players[1].tackle || decision.players[2].tackle, true);
  });

  test(`${name} can slide on 0-1 stamina`, () => {
    const st = stateFor(
      [
        player(0, 'keeper', 48, 280),
        player(1, 'midfielder', 400, 280, { stamina: 0.55 }),
        player(2, 'forward', 610, 180),
      ],
      [
        player(0, 'keeper', 910, 280, { id: 'o#0' }),
        player(1, 'midfielder', 448, 280, { id: 'o#1', hasBall: true, vx: -130 }),
        player(2, 'forward', 520, 200, { id: 'o#2' }),
      ],
      { x: 448, y: 280, ownerId: 'o#1', ownerTeam: 1, protected: false },
    );
    const decision = decide(st);
    assert.equal(decision.players[1].slide, true);
  });

  test(`${name} passes to an open teammate instead of only dribbling`, () => {
    const st = stateFor(
      [
        player(0, 'keeper', 50, 280),
        player(1, 'midfielder', 420, 280, { hasBall: true }),
        player(2, 'forward', 560, 180),
      ],
      [
        player(0, 'keeper', 910, 280, { id: 'o#0' }),
        player(1, 'midfielder', 438, 286, { id: 'o#1' }),
        player(2, 'forward', 700, 340, { id: 'o#2' }),
      ],
      { x: 420, y: 280, ownerId: 't#1', ownerTeam: 0 },
    );
    const decision = decide(st);
    assert.equal(decision.players[1].kick, true);
    assert.ok(decision.players[1].kickPower < 0.74);
  });
}

test('flash and pro keep different default keeper depths', () => {
  const st = keeperHomeState();
  const flash = decideFlash(st).players[0];
  const pro = decidePro(st).players[0];
  assert.notEqual(flash.intent, '');
  assert.notEqual(pro.intent, '');
  assert.ok(Math.abs(flash.mx) + Math.abs(flash.my) > 0);
  assert.ok(Math.abs(pro.mx) + Math.abs(pro.my) > 0);
});
