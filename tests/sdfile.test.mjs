import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSdList, runCommand, UPLOAD_CMD, SD_PREFIX, JOB_FILE, RESUME_FILE, HASH_CMD } from '../www/js/fluidnc/sdfile.js';

test('$SD/List ayrıştırma', () => assert.deepEqual(
  parseSdList(['[FILE:/sd/tablet-is.nc|SIZE:384]', 'ok']), [{ name: 'tablet-is.nc', size: 384 }]));

test('$SD/List: /sd/ öneksiz ad ve başka satırlar', () => assert.deepEqual(
  parseSdList(['[MSG:bir şey]', '[FILE:tablet-devam.nc|SIZE:128]', '[DIR:x]', 'ok']), [{ name: 'tablet-devam.nc', size: 128 }]));

test('runCommand ve sabitler', () => {
  assert.equal(runCommand(JOB_FILE), '$SD/Run=/sd/tablet-is.nc');
  assert.equal(UPLOAD_CMD, '$Xmodem/Receive=');
  assert.equal(SD_PREFIX, '/sd/');
  assert.equal(RESUME_FILE, 'tablet-devam.nc');
  assert.equal(HASH_CMD, null);
});
