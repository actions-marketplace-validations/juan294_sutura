import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const repositoryRoot = resolve(import.meta.dirname, '../../..');

describe('trusted Sutura workflow', () => {
  it('uses default-branch action code with least permissions and no deploy secrets', async () => {
    const workflow = await readFile(resolve(repositoryRoot, '.github/workflows/sutura.yml'), 'utf8');

    expect(workflow).toContain('workflow_run:');
    expect(workflow).toContain('conclusion == \'failure\'');
    expect(workflow).toContain("workflow_run.conclusion == 'timed_out'");
    expect(workflow).toContain("vars.SUTURA_DISABLED != 'true'");
    expect(workflow).toContain("!startsWith(github.event.workflow_run.head_branch, 'sutura/fix-')");
    expect(workflow).toContain('ref: ${{ github.event.repository.default_branch }}');
    expect(workflow).toContain('actions: read');
    expect(workflow).toContain('checks: write');
    expect(workflow).toContain('contents: write');
    expect(workflow).toContain('pull-requests: write');
    expect(workflow).toContain('actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e');
    expect(workflow).toContain('client-id: ${{ vars.SUTURA_APP_CLIENT_ID }}');
    expect(workflow).toContain('private-key: ${{ secrets.SUTURA_APP_PRIVATE_KEY }}');
    expect(workflow).toContain('permission-actions: read');
    expect(workflow).toContain('permission-checks: write');
    expect(workflow).toContain('permission-contents: write');
    expect(workflow).toContain('permission-pull-requests: write');
    expect(workflow).not.toMatch(/^\s+(?:owner|repositories|skip-token-revoke):/mu);
    expect(workflow).toContain('github-token: ${{ steps.sutura-app-token.outputs.token }}');
    expect(workflow).not.toContain('github-token: ${{ github.token }}');
    expect(workflow).toContain('group: sutura-${{ github.event.workflow_run.id }}');
    expect(workflow).toContain('name: Sutura repair monitor');
    expect(workflow).toContain('run-name: "${{ format(');
    expect(workflow).toContain("&& 'No repair needed'");
    expect(workflow).toContain("&& 'Repair requested'");
    expect(workflow).toContain("|| 'Repair not triggered'");
    expect(workflow.match(/^run-name:.*$/gmu)).toHaveLength(1);
    expect(workflow).toContain('name: Attempt verified CI repair');
    expect(workflow).toContain('require-fixed: true');
    expect(workflow).toContain('capture-replay: true');
    expect(workflow).not.toMatch(/deploy|production|environment:/i);
  });

  it('allows CI to be dispatched for a token-created demo PR', async () => {
    const workflow = await readFile(resolve(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
    expect(workflow).toContain('workflow_dispatch:');
  });
});
