import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUSY_FRIENDLY_MESSAGE,
  classifyGeminiError,
  computeRealPipelineProgress,
  createInitialPipelineSteps,
  DEFAULT_MODEL_CONFIG,
  getEdgeKhmerVoiceForSegment,
  resolveTtsProviderChain,
  sanitizeModelConfig,
  setPipelineStepStatus,
  splitKhmerTextForTts,
} from './pipelineUtils.ts';

test('classifyGeminiError converts raw 503 JSON error into clean user message and enables retry + fallback', () => {
  const raw503 = new Error(
    '{"error":{"code":503,"message":"This model is currently experiencing high demand","status":"UNAVAILABLE"}}',
  );
  const res = classifyGeminiError(raw503);
  assert.equal(res.category, 'busy');
  assert.equal(res.statusCode, 503);
  assert.equal(res.retryable, true);
  assert.equal(res.shouldFallback, true);
  assert.equal(res.userMessage, BUSY_FRIENDLY_MESSAGE);
  assert.ok(!res.userMessage.includes('{'));
});

test('classifyGeminiError handles 429 rate limits, timeouts, and auth errors cleanly', () => {
  const rateLimit = classifyGeminiError(new Error('429 RESOURCE_EXHAUSTED'));
  assert.equal(rateLimit.retryable, true);
  assert.equal(rateLimit.shouldFallback, true);
  assert.equal(rateLimit.userMessage, BUSY_FRIENDLY_MESSAGE);

  const timeout = classifyGeminiError(new Error('Request timed out after 90000ms'));
  assert.equal(timeout.category, 'network');
  assert.equal(timeout.retryable, true);

  const auth = classifyGeminiError(new Error('PERMISSION_DENIED: API_KEY_INVALID'));
  assert.equal(auth.category, 'auth');
  assert.equal(auth.retryable, false);
  assert.equal(auth.shouldFallback, false);

  const edgeClosed = classifyGeminiError(
    new Error('Stream closed before the synthesis completed (no turn.end received). The audio is likely truncated.'),
  );
  assert.equal(edgeClosed.category, 'network');
  assert.equal(edgeClosed.retryable, true);
  assert.equal(edgeClosed.shouldFallback, true);

  const nonRetryableStream = classifyGeminiError(
    new Error('An error was encountered in a non-retryable streaming request.'),
  );
  assert.equal(nonRetryableStream.shouldFallback, true);
  assert.equal(nonRetryableStream.userMessage, BUSY_FRIENDLY_MESSAGE);
});

test('computeRealPipelineProgress reflects actual step statuses and TTS progress', () => {
  let steps = createInitialPipelineSteps(true);
  assert.equal(computeRealPipelineProgress(steps), 10); // Upload completed (10/100)

  steps = setPipelineStepStatus(steps, 'extract_audio', 'completed');
  steps = setPipelineStepStatus(steps, 'transcribe', 'completed');
  steps = setPipelineStepStatus(steps, 'translate', 'completed');
  steps = setPipelineStepStatus(steps, 'tts', 'processing');
  const midPct = computeRealPipelineProgress(steps, { step: 'tts', completed: 5, total: 10 });
  assert.equal(midPct, 67); // 10 + 12 + 16 + 18 + 11 = 67

  steps = setPipelineStepStatus(steps, 'tts', 'completed');
  steps = setPipelineStepStatus(steps, 'sync_audio', 'completed');
  steps = setPipelineStepStatus(steps, 'render', 'completed');
  steps = setPipelineStepStatus(steps, 'download', 'completed');
  assert.equal(computeRealPipelineProgress(steps), 100);
});

test('sanitizeModelConfig rejects deprecated or unknown models and preserves supported ones', () => {
  const sanitized = sanitizeModelConfig({
    analysisPrimary: 'gemini-1.5-flash', // prohibited deprecated model
    analysisFallback: 'gemini-3.1-flash-lite',
    ttsPrimary: 'gemini-3.8-flash-lite-tts',
    ttsFallback: 'gemini-3.8-flash-lite-tts',
  });
  assert.equal(sanitized.analysisPrimary, DEFAULT_MODEL_CONFIG.analysisPrimary);
  assert.equal(sanitized.analysisFallback, 'gemini-3.1-flash-lite');
  // Prevents Gemini TTS from falling back onto itself
  assert.equal(sanitized.ttsFallback, 'edge-km-neural');
});

test('getEdgeKhmerVoiceForSegment maps male and female voices to native km-KH voices', () => {
  assert.equal(getEdgeKhmerVoiceForSegment('male', 'Charon').voiceId, 'km-KH-PisethNeural');
  assert.equal(getEdgeKhmerVoiceForSegment('female', 'Kore').voiceId, 'km-KH-SreymomNeural');
});

test('resolveTtsProviderChain builds deduplicated fallback chain ending in verified Khmer providers', () => {
  const chain = resolveTtsProviderChain('gemini-3.8-flash-lite-tts', 'edge-km-neural');
  assert.deepEqual(chain, ['gemini-3.8-flash-lite-tts', 'edge-km-neural', 'google-km-tts']);
});

test('splitKhmerTextForTts chunks long Khmer text along punctuation boundaries', () => {
  const longText =
    'មិនអាចទៅរួចទេ! មួយវិនាទីមុនខ្ញុំនៅលេងហ្គេមសោះ ម៉េចក៏រំលងពេលវេលាមកក្លាយជាជនភៀសខ្លួនក្នុងរាជវង្សដាលីទៅវិញ? ខ្ញុំមិនទៅទេ ខ្ញុំមិនចង់ឱ្យខ្មោចខាំស្លាប់នោះទេ។';
  const chunks = splitKhmerTextForTts(longText, 90);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 90);
    assert.ok(chunk.length > 0);
  }
});
