#!/usr/bin/env node
import { assertReleaseBuildReady } from './release-build-gate.mjs'

assertReleaseBuildReady()
console.log('[release-build-gate] release inputs present')
