// FR-10.8, MC-AC29, MC-AC32
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { handleChangeSpecPart } from '../src/tools/change-spec-part.js';
import { DESCRIBE_OPERATION_TOOL } from '../src/tools/describe.js';
import { buildEverydayTools } from '../src/tools/everyday.js';
import { FIND_OPERATIONS_TOOL } from '../src/tools/find.js';
import { RUN_OPERATION_TOOL } from '../src/tools/run.js';
import { SIZE_BUDGETS } from './fixtures/short-answers/budgets.js';
import { featureSpecFixture } from './fixtures/short-answers/data-detail.js';
import { loadContractEverydayOps } from './helpers/contract-tools.js';
import { FEAT_38, getToolText, makeSpecKey, makeSpecState, startFakeSpecEditApi } from './helpers/s08-api.js';

const specChanged409 = () => ({
  status: 409,
  contentType: 'application/problem+json',
  body: { type: 'about:blank', title: 'Conflict', status: 409, code: 'spec_changed', detail: 'Spec changed.' }
});

describe('S08 change a part of a spec (FR-10.8, MC-AC29)', () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await new Promise<void>((res) => srv.close(() => res()));
    }
  });

  // 1. Happy path on 20,000-char requirements
  it('MC_AC29_replaces_one_line_in_20000_char_spec_with_version_and_length_summary', async () => {
    const oldLine = 'UNIQUE_SPEC_LINE:';
    const newLine = 'EDITED_SPEC:';
    const api = await startFakeSpecEditApi(servers, { spec: makeSpecState({ requirements: featureSpecFixture.requirements }) });

    const res = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'requirements', old: oldLine, new: newLine });
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toBeUndefined();
    const text = getToolText(res);
    expect(text.split('\n')).toHaveLength(1);
    expect(text).toContain('requirements');
    expect(text).toContain('v6');
    expect(text).toContain('20000');
    expect(text).toContain(String(20_000 - oldLine.length + newLine.length));
    expect(api.getCounts()).toEqual({ gets: 1, puts: 1 });

    const putReq = api.requests.find((r) => r.method === 'PUT');
    expect(putReq?.path).toContain(`/${FEAT_38}/spec`);
    const sent = JSON.parse(putReq?.body ?? '{}') as { requirements: { text: string; version: number } };
    expect(sent.requirements.version).toBe(5);
    expect(sent.requirements.text).toContain(newLine);
    expect(sent.requirements.text).not.toContain(oldLine);
  });

  // 2. Not found (0 matches): no PUT, states 0 occurrences
  it('MC_AC29_zero_matches_makes_no_put_and_reports_zero', async () => {
    const api = await startFakeSpecEditApi(servers, { spec: makeSpecState() });
    const res = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'requirements', old: 'TEXT_NOT_IN_SPEC', new: 'replacement' });
    expect(res.isError).toBe(true);
    expect(getToolText(res)).toContain('0');
    expect(api.getCounts().puts).toBe(0);
  });

  // 3. Found multiple times (2+ matches): no PUT, lists exact count and headings
  it('MC_AC29_multiple_matches_makes_no_put_and_lists_headings', async () => {
    const requirements = [
      '## Alpha Section', 'Shared token here.',
      '### Nested Detail', 'Shared token here.',
      '```md', '## Fake Fence Heading', '```',
      '## Beta Section', 'Shared token here.'
    ].join('\n');
    const api = await startFakeSpecEditApi(servers, { spec: makeSpecState({ requirements }) });
    const res = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'requirements', old: 'Shared token here.', new: 'New token.' });

    expect(res.isError).toBe(true);
    const text = getToolText(res);
    expect(text).toContain('3');
    expect(text).toContain('Alpha Section');
    expect(text).toContain('Nested Detail');
    expect(text).toContain('Beta Section');
    expect(text).not.toContain('Fake Fence Heading');
    expect(api.getCounts().puts).toBe(0);
  });

  // 4. 409 spec_changed when old still occurs once after re-read
  it('MC_AC29_409_spec_changed_rereads_once_and_retries_put_when_still_unique', async () => {
    const api = await startFakeSpecEditApi(servers, {
      spec: makeSpecState({ requirements: '## Intro\nLine A\nTarget line\n' }),
      onPutSpec: (attempt) => (attempt === 1 ? specChanged409() : undefined),
      onGetSpec: (attempt, spec) =>
        attempt === 2
          ? { ...spec, requirements: '## Intro\nLine A edited by colleague\nTarget line\n', versions: { ...spec.versions, requirements: 6 } }
          : undefined
    });

    const res = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'requirements', old: 'Target line', new: 'Target line updated' });
    expect(res.isError).toBeUndefined();
    expect(api.getCounts()).toEqual({ gets: 2, puts: 2 });
    const putBodies = api.requests.filter((r) => r.method === 'PUT').map((r) => JSON.parse(r.body) as { requirements: { text: string; version: number } });
    expect(putBodies[0]?.requirements.version).toBe(5);
    expect(putBodies[1]?.requirements.version).toBe(6);
    expect(putBodies[1]?.requirements.text).toContain('Line A edited by colleague');
    expect(putBodies[1]?.requirements.text).toContain('Target line updated');
    expect(getToolText(res)).toContain('v7');
  });

  // 5. 409 spec_changed when someone changed old (0 or >1 after re-read)
  it('MC_AC29_409_spec_changed_stops_when_old_missing_or_duplicated_after_reread', async () => {
    for (const mutated of ['## Intro\nTarget rewritten\n', '## Intro\nTarget line\nTarget line\n']) {
      const api = await startFakeSpecEditApi(servers, {
        spec: makeSpecState({ requirements: '## Intro\nTarget line\n' }),
        onPutSpec: () => specChanged409(),
        onGetSpec: (attempt, spec) =>
          attempt === 2 ? { ...spec, requirements: mutated, versions: { ...spec.versions, requirements: 6 } } : undefined
      });
      const res = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'requirements', old: 'Target line', new: 'Updated' });
      expect(res.isError).toBe(true);
      expect(getToolText(res).toLowerCase()).toContain('someone changed');
      expect(api.getCounts()).toEqual({ gets: 2, puts: 1 });
    }
  });

  // 6. 409 spec_changed twice stops after 2nd PUT; non-spec_changed 409 does not retry
  it('MC_AC29_409_twice_never_sends_third_put_and_other_409_does_not_retry', async () => {
    const doubleConflict = await startFakeSpecEditApi(servers, {
      spec: makeSpecState({ requirements: '## Intro\nTarget line\n' }),
      onPutSpec: () => specChanged409(),
      onGetSpec: (attempt, spec) => (attempt === 2 ? { ...spec, versions: { ...spec.versions, requirements: 6 } } : undefined)
    });
    const resDouble = await handleChangeSpecPart(doubleConflict.deps, { project: 'PPH01', item: 'F-38', part: 'requirements', old: 'Target line', new: 'Updated' });
    expect(resDouble.isError).toBe(true);
    expect(getToolText(resDouble)).toContain('spec_changed');
    expect(doubleConflict.getCounts()).toEqual({ gets: 2, puts: 2 });

    const readOnlyApi = await startFakeSpecEditApi(servers, {
      spec: makeSpecState({ requirements: '## Intro\nTarget line\n' }),
      onPutSpec: () => ({
        status: 409,
        contentType: 'application/problem+json',
        body: { type: 'about:blank', title: 'Conflict', status: 409, code: 'project_read_only', detail: 'Project is completed.' }
      })
    });
    const resReadOnly = await handleChangeSpecPart(readOnlyApi.deps, { project: 'PPH01', item: 'F-38', part: 'requirements', old: 'Target line', new: 'Updated' });
    expect(resReadOnly.isError).toBe(true);
    expect(getToolText(resReadOnly)).toContain('project_read_only');
    expect(readOnlyApi.getCounts()).toEqual({ gets: 1, puts: 1 });
  });

  // 7. new: "" removes old cleanly; old: "" refused before any API call
  it('MC_AC29_empty_new_removes_old_and_empty_old_refused_without_api_calls', async () => {
    const api = await startFakeSpecEditApi(servers, { spec: makeSpecState({ goal: 'Remove this sentence. Keep this.' }) });
    const bad = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'goal', old: '', new: 'x' });
    expect(bad.isError).toBe(true);
    expect(api.requests).toHaveLength(0);

    const ok = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'goal', old: 'Remove this sentence. ', new: '' });
    expect(ok.isError).toBeUndefined();
    expect(api.getSpecState().goal).toBe('Keep this.');
  });

  // 8. Literal $ sequences written verbatim
  it('MC_AC29_dollar_sequences_are_inserted_literally', async () => {
    const literal = "Cost $& $$ $1 $' $` total";
    const api = await startFakeSpecEditApi(servers, { spec: makeSpecState({ goal: 'Before [SLOT] after.' }) });
    const res = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'goal', old: '[SLOT]', new: literal });
    expect(res.isError).toBeUndefined();
    expect(api.getSpecState().goal).toBe(`Before ${literal} after.`);
  });

  // 9. Tricky text: \r\n, trailing spaces, emoji/accents, tick box, criteria tag
  it('MC_AC29_preserves_crlf_trailing_spaces_unicode_tickbox_and_criteria_tag', async () => {
    const oldText = '- [ ] @Auth Verify café 🚀   \r\n- [ ] @Billing Check totals  ';
    const newText = '- [x] @Auth Verify café 🚀   \r\n- [ ] @Billing Check totals  ';
    const api = await startFakeSpecEditApi(servers, { spec: makeSpecState({ criteria: `${oldText}\r\n` }) });
    const res = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'criteria', old: oldText, new: newText });
    expect(res.isError).toBeUndefined();
    expect(api.getSpecState().criteria).toBe(`${newText}\r\n`);
  });

  // 10. Project/item codes and workspace disambiguation
  it('MC_AC29_supports_codes_and_workspace_disambiguation', async () => {
    const api = await startFakeSpecEditApi(servers, { duplicateProject: true, spec: makeSpecState({ goal: 'Alpha goal.' }) });
    const ambig = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'goal', old: 'Alpha', new: 'Gamma' });
    expect(ambig.isError).toBe(true);
    expect(getToolText(ambig)).toContain('Northgate Studio');
    expect(getToolText(ambig)).toContain('Harbor Labs');
    expect(api.getCounts().puts).toBe(0);

    const chosen = await handleChangeSpecPart(api.deps, { workspace: 'Northgate Studio', project: 'pph01', item: 'f38', part: 'goal', old: 'Alpha', new: 'Gamma' });
    expect(chosen.isError).toBeUndefined();
    expect(api.getSpecState().goal).toBe('Gamma goal.');
  });

  // 11. API errors passed on in full and secrets redacted
  it('MC_AC29_passes_422_validation_errors_in_full_and_redacts_secrets', async () => {
    const key = makeSpecKey('zzzz');
    const cfSecret = 'cf-super-secret-value-123456';
    const api = await startFakeSpecEditApi(servers, {
      key,
      cfSecret,
      spec: makeSpecState({ criteria: '- [ ] One' }),
      onPutSpec: () => ({
        status: 422,
        contentType: 'application/problem+json',
        body: {
          type: 'about:blank', title: 'Validation Failed', status: 422, code: 'validation_error',
          detail: `Too many lines (${key} / ${cfSecret})`,
          errors: [{ field: 'criteria.text', code: 'max_lines', message: `Limit is 100 lines (${cfSecret}).` }]
        }
      })
    });
    const res = await handleChangeSpecPart(api.deps, { project: 'PPH01', item: 'F-38', part: 'criteria', old: 'One', new: 'Two' });
    expect(res.isError).toBe(true);
    const text = getToolText(res);
    expect(text).toContain('422 validation_error');
    expect(text).toContain('criteria.text');
    expect(text).toContain('max_lines');
    expect(text).toContain('Limit is 100 lines');
    expect(text).not.toContain(key);
    expect(text).not.toContain(cfSecret);
    expect(text).toContain('[REDACTED]');
  });

  // 12. Rights, annotations, and 20,000-char budget
  it('MC_AC29_MC_AC32_omitted_for_readonly_has_hints_and_fits_20000_char_budget', async () => {
    const fullTools = buildEverydayTools(loadContractEverydayOps());
    const tool = fullTools.find((t) => t.name === 'change_spec_part');
    expect(tool).toBeDefined();
    expect(tool?.annotations?.readOnlyHint).toBe(false);
    expect(tool?.annotations?.destructiveHint).toBe(false);
    const allTools = [...fullTools, FIND_OPERATIONS_TOOL, DESCRIBE_OPERATION_TOOL, RUN_OPERATION_TOOL];
    expect(JSON.stringify(allTools).length).toBeLessThanOrEqual(SIZE_BUDGETS.everydayTools);

    const readOnlyOps = loadContractEverydayOps().filter((op) => op.access === 'read');
    expect(buildEverydayTools(readOnlyOps).find((t) => t.name === 'change_spec_part')).toBeUndefined();

    const roApi = await startFakeSpecEditApi(servers, { readOnly: true, spec: makeSpecState() });
    const roRes = await handleChangeSpecPart(roApi.deps, { project: 'PPH01', item: 'F-38', part: 'goal', old: 'Keep', new: 'Drop' });
    expect(roRes.isError).toBe(true);
    expect(roApi.requests).toHaveLength(0);
  });
});
