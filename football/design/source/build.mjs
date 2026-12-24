/**
 * Rebuild the self-contained review document using Bun. No package install or API key required.
 * Run from the repository root with bun football/design/source/build.mjs.
 */
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {join,resolve} from 'node:path';

const source = import.meta.dir;
const out = resolve(source,'..');
const repo = resolve(source,'../../..');
const file = join(out,'desktop.html');
const load = path=>readFileSync(path,'utf8');
const serialize = obj=>JSON.stringify(obj).replaceAll('<','\\u003c');
const images = Object.fromEntries(['poster','lineup','wide','left','close'].map(name=>[
  name, 'data:image/webp;base64,'+readFileSync(join(out,name+'.webp')).toString('base64')
]));
const fixturePath=join(repo,'docs/data/football-pk/football_pk_flash_vs_pro_g1.replay.json');
// The recording is a local strategy game. Keep the document rebuildable before publishing any PK fixtures.
const sample = existsSync(fixturePath) ? JSON.parse(load(fixturePath))
  : JSON.parse(load(file).match(/id="sampleData">([\s\S]*?)<\/script>/)[1]);
const data = {
  schema:sample.schema, game:sample.game, rulesVersion:sample.rulesVersion,
  meta:sample.meta, summary:sample.summary, track:{...sample.track,intents:sample.track.intents.map(()=>'')},
  participants:sample.participants.map(({id,seat,colorHex,displayName})=>({id,seat,colorHex,displayName})),
  events:sample.events.map(({label,...event})=>event)
};
const result = await Bun.build({
  entrypoints:[join(source,'ui.mjs')], target:'browser', format:'iife', minify:true,
  write:false, sourcemap:'none'
});
if (!result.success) throw new Error(result.logs.join('\n'));
// The original timeline includes a localized label table. The study supplies its own English event labels.
const code=(await result.outputs[0].text()).replace(/[\p{Script=Han}]+/gu,'').replaceAll('</script','<\\/script');
const legal=load(join(repo,'broadcast/player/vendor/three.LICENSE'));
const license=load(join(repo,'LICENSE'));
const html=load(join(source,'desktop.html.in'))
  .replace('PICTURES_PLACEHOLDER',()=>serialize(images))
  .replace('DATA_PLACEHOLDER',()=>serialize(data))
  .replace('/* SCRIPT_PLACEHOLDER */',()=> '/*!\n'+legal+'\n'+license+'\n*/\n'+code);
if(/[\p{Script=Han}]/u.test(html))throw new Error('Check the English-only copy and recording');
writeFileSync(file,html);
console.log('Saved',file,Buffer.byteLength(html),'bytes');
