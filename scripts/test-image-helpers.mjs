import assert from 'node:assert/strict';
import {
  buildStoryImageReferences, inferStoryNpcNames, normalizeNpcVisuals, normalizePlayerVisuals, normalizeWardrobe, resolveStoryOutfits,
} from '../src/services/npcVisualReferences.ts';
import {
  takeImagePlaceholders,
  harvestStoryImages,
  ensureStoryImages,
  buildFallbackStoryImage,
  parseStoryImagesFromObject,
  naiGenerateUrl,
  naiModelsUrl,
  gptImagesUrl,
  gptImageEditsUrl,
  gptModelsUrl,
  buildNaiBody,
  buildGptImageBody,
  buildImagePromptRules,
  snapNaiSize,
  normalizeImageSize,
} from '../src/services/imagePlaceholders.ts';

const peeled = takeImagePlaceholders("先写。\n[[image prompt='1girl, garden' size='832x1216']]\n再写。");
if (peeled.images.length !== 1) throw new Error('parse images single-quote');
if (peeled.images[0].size !== '832x1216') throw new Error('parse size');
if (peeled.text.includes('[[image')) throw new Error('strip failed');

const legacy = takeImagePlaceholders('旧写法\n[[image prompt="swordfight" size="1024x1024"]]');
if (legacy.images[0]?.prompt !== 'swordfight') throw new Error('legacy double-quote');

const pipe = takeImagePlaceholders('管道\n[[image|misty mountain temple|1216x832]]');
if (pipe.images[0]?.prompt !== 'misty mountain temple') throw new Error('pipe prompt');
if (pipe.images[0]?.size !== '1216x832') throw new Error('pipe size');

// 双引号标记嵌在破损 JSON 里时，仍能从 raw 捞回
const broken = '{"text":"山门大开\\n[[image prompt="a Daoist at the gate" size="1024x1024"]]"}';
const recovered = harvestStoryImages({ text: '', raw: broken });
if (recovered.images[0]?.prompt !== 'a Daoist at the gate') {
  throw new Error(`recover from broken json: ${JSON.stringify(recovered.images)}`);
}

const fromObj = parseStoryImagesFromObject({
  story_image: { prompt: 'crimson lotus', size: '832x1216', npc_names: ['陆沉舟', '陆沉舟', '苏月'] },
});
if (fromObj[0]?.prompt !== 'crimson lotus') throw new Error('story_image field');
assert.deepEqual(fromObj[0].npcNames, ['陆沉舟', '苏月']);
assert.deepEqual(takeImagePlaceholders("[[image prompt='A portrait' npcs='陆沉舟，苏月']]").images[0].npcNames, ['陆沉舟', '苏月']);
assert.deepEqual(takeImagePlaceholders("[[image prompt='An empty forest' npcs='']]").images[0].npcNames, []);
assert.deepEqual(harvestStoryImages({
  obj: { story_image: { prompt: 'bamboo forest' } },
  text: "[[image prompt='bamboo forest' npcs='苏月']]",
}).images[0].npcNames, ['苏月']);

const npcs = { Lu: { 名字: '陆沉舟' }, LuShort: { 名字: '陆沉' }, Su: { 名字: '苏月' } };
assert.deepEqual(inferStoryNpcNames('陆沉舟收剑，苏月推门而入。', npcs), ['陆沉舟', '苏月']);
const img = (data) => `data:image/png;base64,${data}`;
const images = normalizeNpcVisuals({
  Lu: { fullBody: img('RlVMTA=='), avatar: img('RkFDRQ==') },
  Su: { fullBody: 'https://example.com/untrusted.png', avatar: img('U1U=') },
  orphan: { avatar: img('REVM') },
}, npcs);
assert.equal(images.orphan, undefined);
assert.equal(images.Su.fullBody, undefined);
const gallery = [
  { narrativeIndex: 0, status: 'done', dataUrl: img('T0xE') },
  { narrativeIndex: 1, status: 'done', dataUrl: img('TEFTVA==') },
  { narrativeIndex: 2, status: 'done', dataUrl: img('TkVX') },
];
const references = buildStoryImageReferences({ narrativeIndex: 2, npcNames: ['陆沉舟', 'Su'] }, npcs, images, gallery);
assert.deepEqual(references.map((item) => item.dataUrl), [images.Lu.fullBody, images.Su.avatar, gallery[1].dataUrl]);
assert.match(references[0].description, /陆沉舟/);
assert.match(references[1].description, /苏月/);
assert.match(references[2].description, /Previous story scene/);
assert.deepEqual(buildStoryImageReferences({ narrativeIndex: 2 }, npcs, images, [gallery[0], gallery[2]]), []);

const outfitImage = img('Uk9CRQ==');
const wardrobe = normalizeWardrobe([
  { id: 'blue', name: '玄云袍', dataUrl: outfitImage },
  { id: 'dup', name: ' 玄云袍 ', dataUrl: img('T1RIRVI=') },
  { id: 'cape', name: '云袍', dataUrl: img('Q0FQRQ==') },
  { id: 'bad', name: '空白', dataUrl: 'https://example.com/no.png' },
]);
assert.deepEqual(wardrobe.map(({ id }) => id), ['blue', 'cape']);
const groom = normalizePlayerVisuals({ avatar: img('UExBWUVS'), appearance: '  青发浅瞳  ' });
assert.deepEqual(groom, { avatar: img('UExBWUVS'), appearance: '青发浅瞳' });
const artwork = parseStoryImagesFromObject({
  story_image: { prompt: 'hero wears 玄云袍', include_player: true, outfits: [{ name: '玄云袍', wearer: '主角' }] },
})[0];
assert.equal(artwork.includePlayer, true);
assert.deepEqual(takeImagePlaceholders("[[image prompt='the robe' player='false' outfits='玄云袍@苏月']]").images[0],
  { prompt: 'the robe', size: '1024x1024', includePlayer: false, outfits: [{ name: '玄云袍', wearer: '苏月' }] });
assert.deepEqual(resolveStoryOutfits(artwork.outfits, artwork.prompt, wardrobe), [{ id: 'blue', name: '玄云袍', wearer: '主角' }]);
assert.deepEqual(resolveStoryOutfits([], artwork.prompt, wardrobe), []);
assert.deepEqual(resolveStoryOutfits(undefined, artwork.prompt, wardrobe), [{ id: 'blue', name: '玄云袍' }]);
assert.match(buildImagePromptRules(wardrobe.map(({ name }) => name)), /\["玄云袍","云袍"\]/);
assert(!buildImagePromptRules(wardrobe.map(({ name }) => name)).includes(outfitImage));

const renamedWardrobe = [{ ...wardrobe[0], name: '青山袍' }];
const player = { name: '云澈', visuals: groom };
const fullScene = buildStoryImageReferences({
  narrativeIndex: 2, npcNames: ['陆沉舟'], includePlayer: true,
  outfits: resolveStoryOutfits(artwork.outfits, artwork.prompt, wardrobe),
}, npcs, images, gallery, player, renamedWardrobe);
assert.deepEqual(fullScene.map(({ dataUrl }) => dataUrl), [groom.avatar, images.Lu.fullBody, outfitImage, gallery[1].dataUrl]);
assert.match(fullScene[2].description, /玄云袍.*云澈/);
assert.equal(buildStoryImageReferences({ narrativeIndex: 2, includePlayer: false }, npcs, images, [], player, wardrobe).length, 0);

const ensured = ensureStoryImages([], '雾气散去，青衣女子立于断桥之上，手中长剑映出冷光，远处山门隐约可见，松涛阵阵，鹤影掠过云端。');
if (!ensured.length) throw new Error('fallback missing');
if (buildFallbackStoryImage('太短了') !== null) throw new Error('short should be null');

if (naiGenerateUrl('https://create.suanbohe.com') !== 'https://create.suanbohe.com/ai/generate-image') {
  throw new Error('nai generate url');
}
if (naiGenerateUrl('https://dangao.iisbo.com/') !== 'https://dangao.iisbo.com/ai/generate-image') {
  throw new Error('nai generate url should not append /api');
}
if (naiGenerateUrl('https://create.suanbohe.com/api') !== 'https://create.suanbohe.com/api/ai/generate-image') {
  throw new Error('nai generate url keeps user /api');
}
if (naiModelsUrl('https://create.suanbohe.com/api') !== 'https://create.suanbohe.com/api/models') {
  throw new Error('nai models url');
}
if (gptImagesUrl('https://api.openai.com') !== 'https://api.openai.com/v1/images/generations') {
  throw new Error('gpt images url');
}
if (gptModelsUrl('https://api.openai.com/v1') !== 'https://api.openai.com/v1/models') {
  throw new Error('gpt models url');
}
assert.equal(gptImageEditsUrl('https://api.openai.com/v1/images/generations'), 'https://api.openai.com/v1/images/edits');
assert.equal(gptImageEditsUrl('https://api.openai.com/v1/images/edits'), 'https://api.openai.com/v1/images/edits');

const nai = buildNaiBody({
  prompt: 'a',
  model: 'nai-diffusion-4-5-full',
  size: '1024x1024',
  steps: 23,
  scale: 7,
  negative: 'low quality',
});
if (nai.action !== 'generate') throw new Error('nai action');
if (nai.parameters.n_samples !== 1) throw new Error('nai n_samples');

const gpt = buildGptImageBody({ prompt: 'a', model: 'gpt-image-1', size: '832x1216' });
if (gpt.size !== '1024x1536') throw new Error(`gpt size ${gpt.size}`);
if (gpt.output_format !== 'png') throw new Error('gpt output_format');

if (snapNaiSize(1000, 1000).width % 64 !== 0) throw new Error('snap');
if (normalizeImageSize('bad') !== '1024x1024') throw new Error('normalize');

console.log('PASS image helpers');
