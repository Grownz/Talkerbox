import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyseEmotion, NEUTRAL, isGreeting } from '../src/lib/emotion.ts'

const kind = (t: string) => analyseEmotion(t).kind

test('plain sentences are neutral', () => {
  for (const t of ['Der Zug fährt um drei Uhr ab.', 'The file is in the folder.', '', '   ', '!!!', 'Ok.']) assert.deepEqual(analyseEmotion(t), NEUTRAL, t)
})

test('German and English words, inflections included', () => {
  assert.equal(kind('Das freut mich sehr.'), 'joy')
  assert.equal(kind('Das ist wunderbar, ich bin so glücklich!'), 'joy')
  assert.equal(kind('That is great, I love it.'), 'joy')
  assert.equal(kind('Leider ist das sehr schade.'), 'sadness')
  assert.equal(kind("I'm sorry, that is sad."), 'sadness')
  assert.equal(kind('Das tut mir leid.'), 'sadness')
  assert.equal(kind('Das ist eine Frechheit, ich bin wütend.'), 'anger')
  assert.equal(kind("I'm furious, this is unacceptable!"), 'anger')
  assert.equal(kind('Wow, das ist ja unglaublich!'), 'surprise')
  assert.equal(kind('Hmm, vielleicht liegt es daran.'), 'thinking')
  assert.equal(kind('Maybe it depends, I wonder why.'), 'thinking')
})

test('short stems only match whole words', () => {
  assert.equal(kind('Wir wohnen oben, das Mistbeet ist nah.'), 'neutral', 'oben, Mistbeet: stems inside other words')
  assert.equal(kind('Sie trug eine Mütze und ein Madonna-Shirt.'), 'neutral')
  assert.equal(kind('Das Wohnen am Hang ist nett.'), 'neutral')
})

test('negation takes the word back, and for joy and sadness lends a little to the opposite', () => {
  assert.equal(kind('Ich bin nicht froh.'), 'neutral')
  assert.equal(kind('I am not happy about it.'), 'neutral')
  assert.equal(kind("It isn't great."), 'neutral')
  // Two negated joy words are worth a sad sentence.
  assert.equal(kind('Das ist nicht schön und auch nicht toll.'), 'sadness')
})

test('emoji and punctuation count', () => {
  assert.equal(kind('Geschafft 🎉'), 'joy')
  assert.equal(kind('So ein Tag 😢'), 'sadness')
  assert.equal(kind('Na warte 😡'), 'anger')
  assert.equal(kind('Was?! Wirklich?!'), 'surprise')
  assert.equal(kind('Wie funktioniert das eigentlich? Warum?'), 'thinking')
  assert.equal(kind('Wie spät ist es?'), 'neutral', 'a plain question is not thinking')
})

test('strength: one word is moderate, more evidence and exclamation are stronger, never above 1', () => {
  const one = analyseEmotion('Das ist toll.').strength
  const bang = analyseEmotion('Das ist toll!').strength
  const many = analyseEmotion('Das ist toll, super, wunderbar, ich freue mich! 🎉').strength
  assert.ok(one > 0.3 && one <= 0.5, `${one}`)
  assert.ok(bang > one && many > bang && many <= 1, `${bang} ${many}`)
  assert.equal(analyseEmotion('WOW!!! Unglaublich!!! Wahnsinn!!! Krass!!!').strength <= 1, true)
  assert.equal(analyseEmotion('SO EIN MIST!').kind, 'anger')
})

test('the strongest mood wins; markdown and odd input do not break it', () => {
  assert.equal(kind('Leider, schade, traurig, aber ich freue mich.'), 'sadness')
  assert.equal(kind('**Super** _toll_ `code`'), 'joy')
  assert.doesNotThrow(() => analyseEmotion('\u0000\uD83D' + 'x'.repeat(10000)))
})

test('greetings are found at the start of a sentence only', () => {
  for (const t of ['Hallo!', 'Hi, wie geht es?', '**Guten Morgen**', '😊 Hey there', 'Herzlich willkommen.', 'Schön, dich zu sehen 👋']) assert.ok(isGreeting(t), t)
  for (const t of ['Die Halle ist groß.', 'History matters.', 'Ich sage hallo.', 'Guten Appetit!', 'Hi-Fi is nice.']) assert.ok(!isGreeting(t), t)
})
