import assert from 'node:assert/strict'
import test from 'node:test'
import { builderPublishArgs } from './builder-publish-args.mjs'

test('empty source adds no publish config', () => {
  assert.deepEqual(builderPublishArgs(''), [])
})

test('https source becomes generic publish config', () => {
  assert.deepEqual(builderPublishArgs('https://updates.example.test/rc'), [
    '-c.publish.0.provider=generic',
    '-c.publish.0.url=https://updates.example.test/rc',
    '-c.publish.0.channel=rc'
  ])
})

test('build metadata uses the same explicit channel as the client updater', () => {
  assert.deepEqual(builderPublishArgs('https://updates.example.test/stable', 'stable'), [
    '-c.publish.0.provider=generic',
    '-c.publish.0.url=https://updates.example.test/stable',
    '-c.publish.0.channel=stable'
  ])
  assert.throws(() => builderPublishArgs('https://updates.example.test/rc', '../rc'), /channel/i)
})

test('http source is rejected', () => {
  assert.throws(() => builderPublishArgs('http://updates.example.test'), /HTTPS/)
})
