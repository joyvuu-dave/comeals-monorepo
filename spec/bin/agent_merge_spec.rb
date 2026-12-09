# frozen_string_literal: true

require 'rails_helper'

# bin/agent-merge merges a finished agent branch: checks that it is pushed
# with a passing CI run on its newest commit, fast-forwards main, pushes,
# migrates when the branch added one, cleans up, deletes the local branch,
# and deletes the branch on origin. It runs here against a throwaway
# repository with a bare origin (spec/support/throwaway_repository.rb). The
# repository's bin/agent-worktree-done is the real script; its bin/rails,
# dropdb and gh are fakes.
RSpec.describe 'bin/agent-merge', bash_coverage: BashCoverage.new('spec/bin/agent_merge_spec.rb') do
  include ThrowawayRepository

  let(:script) { File.join(ScriptSandbox::REPO, 'bin/agent-merge') }
  let(:worktree) { worktree_path('fix-it') }
  let(:rails) { '' }
  let(:run_url) { 'https://github.com/joyvuu-dave/comeals-monorepo/actions/runs/42' }

  before do
    sandbox.fake('dropdb')
    sandbox.fake_script('bin/rails', rails)
    make_repository('README.md' => "Comeals\n", 'db/structure.sql' => "-- schema\n",
                    'bin/agent-worktree-done' => ThrowawayRepository::RealScript.new('bin/agent-worktree-done'))
    git('worktree', 'add', '-q', '-b', 'agent/fix-it', worktree, 'main')
  end

  def run(*, env: {}, chdir: repo) = sandbox.run(script, *, env: git_env.merge(env), chdir: chdir)

  def origin_main = git('rev-parse', 'main', chdir: origin)

  def origin_branches = git('branch', '--format=%(refname:short)', chdir: origin).lines.map(&:strip)

  def ci_answers(by_sha, otherwise: 'exit 0')
    cases = by_sha.transform_keys { |sha| "api repos/{owner}/{repo}/actions/workflows/ci.yml/runs?head_sha=#{sha}&*" }
                  .transform_values { |line| line.empty? ? 'exit 0' : sandbox.says("#{line}\n") }
    sandbox.fake('gh', sandbox.answers(cases, otherwise: otherwise))
  end

  def push_with_passing_ci(sha, branch: 'agent/fix-it')
    git('push', '-q', 'origin', branch, chdir: worktree)
    ci_answers({ sha => "#{sha}|completed|success|#{run_url}" })
  end

  # A commit pushed to origin from another clone, as if someone else had
  # pushed it.
  def push_from_elsewhere(files)
    other = File.join(sandbox.dir, 'other-clone')
    git('clone', '-q', origin, other, chdir: sandbox.dir) unless File.exist?(other)
    pushed = commit(files, chdir: other)
    git('push', '-q', 'origin', 'main', chdir: other)
    pushed
  end

  def expect_nothing_merged(head)
    expect(git('rev-parse', 'main')).to eq(head)
    expect(origin_main).to eq(head)
    expect(branches).to include('agent/fix-it')
    expect(File).to exist(worktree)
  end

  it 'merges the branch, pushes main, removes the worktree, deletes the local branch and deletes the remote branch' do
    work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
    push_with_passing_ci(work)

    result = run('fix-it')

    expect(result).to be_success, result.output
    expect(git('rev-parse', 'main')).to eq(work)
    expect(origin_main).to eq(work)
    expect(origin_branches).to eq(['main'])
    expect(File).not_to exist(worktree)
    expect(branches).to eq(['main'])
    expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_fix_it',
                                                'dropdb --if-exists comeals_admin_e2e_fix_it'])
    expect(result.output).to end_with("\nMerged agent/fix-it into main, pushed, and cleaned up.\n")
  end

  context 'when the branch adds a migration' do
    before do
      work = commit({ 'db/migrate/20261019000000_add_thing.rb' => "class AddThing; end\n" }, chdir: worktree)
      push_with_passing_ci(work)
    end

    it 'migrates the development database' do
      result = run('fix-it')

      expect(result).to be_success, result.output
      expect(sandbox.calls_to('bin/rails').map(&:line)).to eq(['bin/rails db:migrate'])
      expect(result.output).to include('==> branch added migrations; migrating the development database')
      expect(result.output).not_to include('dump differs')
    end

    context 'when the dump of the development database differs from the merged file' do
      let(:rails) { 'echo "-- the same rule in another form" >> db/structure.sql' }

      it 'prints the difference and puts back the merged db/structure.sql' do
        result = run('fix-it')

        expect(result).to be_success, result.output
        expect(result.output).to include("the development database's dump differs from the merged db/structure.sql",
                                         '+-- the same rule in another form',
                                         '==> put back the merged db/structure.sql')
        expect(File.read(File.join(repo, 'db/structure.sql'))).to eq("-- schema\n")
        expect(git('status', '--porcelain')).to be_empty
      end
    end
  end

  # After a deploy the migrations production ran are deleted. The
  # development database ran them already, so there is nothing to migrate.
  context 'when the branch only deletes a migration' do
    before do
      commit({ 'db/migrate/20261019000000_add_thing.rb' => "class AddThing; end\n" })
      git('push', '-q', 'origin', 'main')
      git('rebase', '-q', 'main', chdir: worktree)
      work = commit({ 'db/migrate/20261019000000_add_thing.rb' => nil }, chdir: worktree)
      push_with_passing_ci(work)
    end

    it 'does not migrate the development database' do
      result = run('fix-it')

      expect(result).to be_success, result.output
      expect(sandbox.calls_to('bin/rails')).to be_empty
      expect(result.output).not_to include('branch added migrations')
    end
  end

  it 'brings main up to date with origin first, when only origin moved' do
    pushed = push_from_elsewhere('other.rb' => "1\n")
    git('fetch', '-q')
    git('rebase', '-q', 'origin/main', chdir: worktree)
    work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
    push_with_passing_ci(work)

    result = run('fix-it')

    expect(result).to be_success, result.output
    expect(git('rev-parse', 'main')).to eq(work)
    expect(git('rev-list', '--count', "#{pushed}..main")).to eq('1')
  end

  # The merge and the push are done by then; the uncommitted work stays
  # where it was, and so do the local and remote branches, so a second run
  # after discarding the uncommitted work finishes the cleanup.
  it 'stops at cleanup when the worktree has uncommitted changes, and a second run finishes after discarding them' do
    work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
    push_with_passing_ci(work)
    draft = File.join(worktree, 'draft.rb')
    File.write(draft, "1\n")

    first = run('fix-it')

    expect(first.exitstatus).to eq(1)
    expect(origin_main).to eq(work)
    expect(origin_branches).to include('agent/fix-it')
    expect(first.output).to include('The worktree at .claude/worktrees/fix-it has uncommitted changes:')
    expect(File.read(draft)).to eq("1\n")
    expect(branches).to include('agent/fix-it')

    File.delete(draft)
    second = run('fix-it')

    expect(second).to be_success, second.output
    expect(File).not_to exist(worktree)
    expect(branches).to eq(['main'])
    expect(origin_branches).to eq(['main'])
    expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_fix_it',
                                                'dropdb --if-exists comeals_admin_e2e_fix_it'])
  end

  it 'migrates and cleans up locally before deleting on origin, and prints how to finish if remote delete fails' do
    work = commit({ 'db/migrate/20261019000000_add_thing.rb' => "class AddThing; end\n" }, chdir: worktree)
    push_with_passing_ci(work)
    hook = File.join(origin, 'hooks', 'pre-receive')
    File.write(hook, <<~SH)
      #!/bin/sh
      while read -r _old new _ref; do
        if [ "$new" = "0000000000000000000000000000000000000000" ]; then
          echo "remote refused branch delete" >&2
          exit 1
        fi
      done
    SH
    File.chmod(0o755, hook)

    result = run('fix-it')

    expect(result.exitstatus).to eq(1)
    expect(origin_main).to eq(work)
    expect(sandbox.calls_to('bin/rails').map(&:line)).to eq(['bin/rails db:migrate'])
    expect(File).not_to exist(worktree)
    expect(branches).to eq(['main'])
    expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_fix_it',
                                                'dropdb --if-exists comeals_admin_e2e_fix_it'])
    expect(origin_branches).to include('agent/fix-it')
    expect(result.output).to include('Merged agent/fix-it into main and pushed main',
                                     'agent/fix-it is still on origin.',
                                     'git push origin --delete agent/fix-it')
    expect(result.output).not_to include('cleaned up')
  end

  it 'reports that origin could not be asked when git ls-remote fails at the final step' do
    work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
    real_git = File.join(sandbox.dir, 'safebin', 'git')
    sandbox.fake('git', <<~BASH)
      if [ "${1:-}" = "ls-remote" ]; then
        echo "fatal: could not read from remote repository" >&2
        exit 128
      fi
      exec #{real_git.shellescape} "$@"
    BASH

    result = run('fix-it', env: { 'CI_CHECK' => 'skip' })

    expect(result.exitstatus).to eq(1)
    expect(origin_main).to eq(work)
    expect(File).not_to exist(worktree)
    expect(branches).to eq(['main'])
    expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_fix_it',
                                                'dropdb --if-exists comeals_admin_e2e_fix_it'])
    expect(result.output).to include('Merged agent/fix-it into main and pushed main',
                                     'could not ask origin whether agent/fix-it exists there.',
                                     'git push origin --delete agent/fix-it')
    expect(result.output).not_to include('is still on origin')
    expect(result.output).not_to include('cleaned up')
  end

  it 'succeeds when the branch on origin disappears between ls-remote and delete' do
    work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
    push_with_passing_ci(work)
    real_git = File.join(sandbox.dir, 'safebin', 'git')
    sandbox.fake('git', <<~BASH)
      if [ "$*" = "push origin --delete agent/fix-it" ]; then
        #{real_git.shellescape} -C #{origin.shellescape} branch -D agent/fix-it >/dev/null
      fi
      exec #{real_git.shellescape} "$@"
    BASH

    result = run('fix-it')

    expect(result).to be_success, result.output
    expect(origin_main).to eq(work)
    expect(origin_branches).to eq(['main'])
    expect(File).not_to exist(worktree)
    expect(branches).to eq(['main'])
    expect(result.output).to end_with("\nMerged agent/fix-it into main, pushed, and cleaned up.\n")
  end

  it 'reports that origin could not be asked when remote delete fails and the follow-up ls-remote also fails' do
    work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
    git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
    hook = File.join(origin, 'hooks', 'pre-receive')
    File.write(hook, <<~SH)
      #!/bin/sh
      while read -r _old new _ref; do
        if [ "$new" = "0000000000000000000000000000000000000000" ]; then
          echo "remote refused branch delete" >&2
          exit 1
        fi
      done
    SH
    File.chmod(0o755, hook)
    real_git = File.join(sandbox.dir, 'safebin', 'git')
    sandbox.fake('git', <<~BASH)
      if [ "${1:-}" = "ls-remote" ]; then
        if [ -f "$SANDBOX_DIR/ls-remote-seen" ]; then
          echo "fatal: could not read from remote repository" >&2
          exit 128
        fi
        : > "$SANDBOX_DIR/ls-remote-seen"
      fi
      exec #{real_git.shellescape} "$@"
    BASH

    result = run('fix-it', env: { 'CI_CHECK' => 'skip' })

    expect(result.exitstatus).to eq(1)
    expect(origin_main).to eq(work)
    expect(File).not_to exist(worktree)
    expect(branches).to eq(['main'])
    expect(origin_branches).to include('agent/fix-it')
    expect(result.output).to include('Merged agent/fix-it into main and pushed main',
                                     'could not ask origin whether agent/fix-it exists there.',
                                     'git push origin --delete agent/fix-it')
    expect(result.output).not_to include('is still on origin')
    expect(result.output).not_to include('cleaned up')
  end

  it 'skips the cleanup when the worktree is gone already' do
    work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
    push_with_passing_ci(work)
    git('worktree', 'remove', worktree)

    result = run('fix-it')

    expect(result).to be_success, result.output
    expect(result.output).to include('No worktree at .claude/worktrees/fix-it (already removed); skipping cleanup.')
    expect(branches).to eq(['main'])
    expect(sandbox.calls_to('dropdb')).to be_empty
  end

  describe 'CI check' do
    it 'refuses when the branch is not pushed to origin' do
      head = git('rev-parse', 'main')
      commit({ 'app.rb' => "1\n" }, chdir: worktree)

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        Branch agent/fix-it is not pushed to origin.
        Push it and open a pull request so CI runs, then rerun bin/agent-merge fix-it:
          git push -u origin agent/fix-it && gh pr create --fill
      OUT
      expect_nothing_merged(head)
    end

    it 'refuses when origin has an older commit than the local branch' do
      head = git('rev-parse', 'main')
      older = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
      newer = commit({ 'app.rb' => "2\n" }, chdir: worktree)
      ci_answers({ older => "#{older}|completed|success|#{run_url}",
                   newer => "#{newer}|completed|success|#{run_url}" })

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        origin/agent/fix-it is at #{older[0, 7]}, not local agent/fix-it (#{newer[0, 7]}).
        Push the branch and wait for CI to pass on #{newer[0, 7]}, then rerun bin/agent-merge fix-it:
          git push --force-with-lease origin agent/fix-it
      OUT
      expect_nothing_merged(head)
    end

    it 'refuses when there is no CI run for the commit' do
      head = git('rev-parse', 'main')
      work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
      ci_answers({})

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        No CI run found for agent/fix-it at #{work[0, 7]}.
        Open a pull request so CI runs, wait for it to pass, then rerun bin/agent-merge fix-it:
          gh pr create --fill
      OUT
      expect_nothing_merged(head)
    end

    it 'refuses when the CI run has not ended' do
      head = git('rev-parse', 'main')
      work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
      ci_answers({ work => "#{work}|in_progress||#{run_url}" })

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        CI for agent/fix-it (#{work[0, 7]}) has not finished (status: in_progress).
        Run: #{run_url}
        Wait for it to finish, then rerun bin/agent-merge fix-it:
          gh pr checks --watch
      OUT
      expect_nothing_merged(head)
    end

    it 'refuses when the CI run conclusion is failure' do
      head = git('rev-parse', 'main')
      work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
      ci_answers({ work => "#{work}|completed|failure|#{run_url}" })

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        CI for agent/fix-it (#{work[0, 7]}) did not pass (conclusion: failure).
        Run: #{run_url}
        Fix the failure, push, wait for CI to pass, then rerun bin/agent-merge fix-it.
      OUT
      expect_nothing_merged(head)
    end

    it 'refuses when the CI run conclusion is cancelled' do
      head = git('rev-parse', 'main')
      work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
      ci_answers({ work => "#{work}|completed|cancelled|#{run_url}" })

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        CI for agent/fix-it (#{work[0, 7]}) did not pass (conclusion: cancelled).
        Run: #{run_url}
        Fix the failure, push, wait for CI to pass, then rerun bin/agent-merge fix-it.
      OUT
      expect_nothing_merged(head)
    end

    it 'refuses when a passed CI run exists only for an older commit of the branch' do
      head = git('rev-parse', 'main')
      older = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      newer = commit({ 'app.rb' => "2\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
      # Passed run exists for older; none for newer. Also if a query omits head_sha,
      # returning older's passed run still gets rejected by the script.
      ci_answers({ older => "#{older}|completed|success|#{run_url}",
                   newer => '' },
                 otherwise: sandbox.says("#{older}|completed|success|#{run_url}\n"))

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include("No CI run found for agent/fix-it at #{newer[0, 7]}.")
      expect_nothing_merged(head)
    end

    it 'refuses when GitHub returns a passed CI run for an older commit instead of the newest commit' do
      head = git('rev-parse', 'main')
      older = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      newer = commit({ 'app.rb' => "2\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
      ci_answers({ newer => "#{older}|completed|success|#{run_url}" })

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        The CI run GitHub returned is for #{older[0, 7]}, not agent/fix-it (#{newer[0, 7]}).
        Wait for CI to pass on #{newer[0, 7]}, then rerun bin/agent-merge fix-it:
          gh pr checks --watch
      OUT
      expect_nothing_merged(head)
    end

    it 'refuses when gh is missing' do
      head = git('rev-parse', 'main')
      work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        gh is not installed, so CI cannot be checked for agent/fix-it (#{work[0, 7]}).
        Install gh and sign in (gh auth login), then rerun bin/agent-merge fix-it.
      OUT
      expect_nothing_merged(head)
    end

    it 'refuses when gh is not signed in' do
      head = git('rev-parse', 'main')
      work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
      sandbox.fake('gh', 'echo "To get started with GitHub CLI, please run: gh auth login" >&2; exit 4')

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include(
        "Could not read CI status from GitHub for agent/fix-it (#{work[0, 7]}).",
        'Check your sign-in (gh auth status) and network, then rerun bin/agent-merge fix-it.'
      )
      expect_nothing_merged(head)
    end

    it 'refuses when gh cannot reach GitHub' do
      head = git('rev-parse', 'main')
      work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
      git('push', '-q', 'origin', 'agent/fix-it', chdir: worktree)
      sandbox.fake('gh', 'echo "error connecting to api.github.com" >&2; exit 1')

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include('error connecting to api.github.com',
                                       "Could not read CI status from GitHub for agent/fix-it (#{work[0, 7]}).")
      expect_nothing_merged(head)
    end

    it 'skips the CI check when CI_CHECK=skip and merges an unpushed branch cleanly' do
      work = commit({ 'app.rb' => "1\n" }, chdir: worktree)

      result = run('fix-it', env: { 'CI_CHECK' => 'skip' })

      expect(result).to be_success, result.output
      expect(result.output).to include('Skipping CI check (CI_CHECK=skip).')
      expect(git('rev-parse', 'main')).to eq(work)
      expect(origin_main).to eq(work)
      expect(origin_branches).to eq(['main'])
      expect(branches).to eq(['main'])
    end

    it 'refuses an unknown CI_CHECK value without changing anything' do
      head = git('rev-parse', 'main')
      commit({ 'app.rb' => "1\n" }, chdir: worktree)

      result = run('fix-it', env: { 'CI_CHECK' => 'yes' })

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq("CI_CHECK is \"yes\". It must be empty or skip. Nothing was changed.\n")
      expect_nothing_merged(head)
    end
  end

  it 'refuses a branch that is not a fast-forward of main before checking CI' do
    commit({ 'app.rb' => "1\n" }, chdir: worktree)
    head = commit({ 'main.rb' => "1\n" })
    git('push', '-q')

    result = run('fix-it')

    expect(result.exitstatus).to eq(1)
    expect(result.output).to include("agent/fix-it is not a fast-forward of main. Rebase it in its worktree:\n  " \
                                     "cd .claude/worktrees/fix-it && git rebase main\n")
    expect(result.output).not_to include('not pushed to origin')
    expect_nothing_merged(head)
  end

  it 'refuses when main has commits that origin does not' do
    commit({ 'app.rb' => "1\n" }, chdir: worktree)
    head = git('rev-parse', 'main')
    local = commit({ 'local.rb' => "1\n" }, message: 'waiting on a fix')

    result = run('fix-it')

    expect(result.exitstatus).to eq(1)
    short = git('rev-parse', '--short', local)
    expect(result.output).to include("main already has commit(s) that origin/main does not:\n" \
                                     "#{short} waiting on a fix\n", 'them first (git push)')
    expect(origin_main).to eq(head)
    expect(branches).to include('agent/fix-it')
  end

  it 'refuses when main and origin have each moved' do
    push_from_elsewhere('other.rb' => "1\n")
    commit({ 'local.rb' => "1\n" })

    result = run('fix-it')

    expect(result.exitstatus).to eq(1)
    expect(result.output).to eq("Local main and origin/main have each moved. Sort that out by\n" \
                                "hand before merging anything.\n")
    expect(branches).to include('agent/fix-it')
  end

  it 'refuses when there is no branch of that name' do
    result = run('other')

    expect(result.exitstatus).to eq(1)
    expect(result.output).to eq("No branch named agent/other.\n")
  end

  it 'refuses, and leaves the changes alone, when the main checkout has uncommitted changes' do
    commit({ 'app.rb' => "1\n" }, chdir: worktree)
    head = git('rev-parse', 'main')
    File.write(File.join(repo, 'README.md'), "changed\n")

    result = run('fix-it')

    expect(result.exitstatus).to eq(1)
    expect(result.output).to include("The main checkout has uncommitted changes:\n M README.md\n")
    expect(File.read(File.join(repo, 'README.md'))).to eq("changed\n")
    expect_nothing_merged(head)
  end

  it 'refuses when the main checkout is not on main' do
    git('checkout', '-q', '-b', 'side')

    result = run('fix-it')

    expect(result.exitstatus).to eq(1)
    expect(result.output).to eq("The main checkout is on 'side', not main.\n" \
                                "Switch it back to main first: git checkout main\n")
  end

  it 'refuses to run from inside a worktree' do
    result = run('fix-it', chdir: worktree)

    expect(result.exitstatus).to eq(1)
    expect(result.output).to eq("Run this from the main checkout, not from inside a worktree.\n")
  end

  [[], %w[two names], ['Fix-It']].each do |args|
    it "prints the usage for #{args.inspect}" do
      result = run(*args)

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq("usage: bin/agent-merge <task-name>\n")
    end
  end

  # See the same example in agent_worktree_spec.rb: from a folder inside
  # the main checkout, git prints the two folders in different forms.
  it 'works from a folder inside the main checkout' do
    work = commit({ 'app.rb' => "1\n" }, chdir: worktree)
    push_with_passing_ci(work)

    result = run('fix-it', chdir: File.join(repo, 'db'))

    expect(result).to be_success, result.output
    expect(origin_main).to eq(work)
  end
end
