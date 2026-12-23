import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dockerfileStages, resolved, userOf } from '../src/dockerfiles.js'

const lastUser = (text: string): string | undefined => {
  const last = dockerfileStages(text).at(-1)
  return last && userOf(last)
}

test('a stage gives its image with the default values of the arguments', () => {
  const stages = dockerfileStages('ARG VERSION=24\nARG BASE\nFROM --platform=linux/amd64 node:${VERSION}-alpine AS build\nFROM ${BASE}\nFROM ${OTHER:-debian:13}\nFROM Build\n')
  assert.deepEqual(stages.map((stage) => stage.image), ['node:24-alpine', '${BASE}', 'debian:13', undefined])
  assert.equal(stages[3].from, stages[0])
  assert.equal(resolved('mongo:9.0${SUFFIX:-}'), 'mongo:9.0')
})

test('the user of an image is the last one of its last stage, or of the stage it starts from', () => {
  assert.equal(lastUser('FROM node AS base\nUSER node\nFROM base\nRUN ls\n'), 'node')
  assert.equal(lastUser('FROM node AS build\nUSER node\nFROM node\n'), undefined)
  assert.equal(lastUser('FROM node\nUSER node\nUSER root\n'), 'root')
  assert.equal(lastUser('FROM node\nARG NAME=app\nENV ID=10 NAME2="$NAME"\nUSER ${NAME2}:$ID\n'), 'app:10')
  assert.equal(lastUser('ARG NAME=app\nFROM node\nARG NAME\nUSER $NAME\n'), 'app')
  assert.equal(lastUser('FROM mcr.microsoft.com/dotnet/aspnet:10.0\nUSER $APP_UID\n'), '1654')
  assert.equal(lastUser('FROM node\nUSER $UNSET\n'), '$UNSET')
})

test('a line that only looks like an instruction is not read as one', () => {
  assert.equal(lastUser('FROM node\nUSER node\nRUN echo \\\n  # USER a\n  USER root\n# USER root\nRUN <<EOF\nUSER root\nEOF\n'), 'node')
})
