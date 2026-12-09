# frozen_string_literal: true

require 'rails_helper'

# bin/agent-worktree-done removes a task's worktree and drops its two
# databases, or (--check-run) cleans up a Foreman check run. It runs here
# against a throwaway repository (spec/support/throwaway_repository.rb);
# dropdb is a fake.
RSpec.describe 'bin/agent-worktree-done', bash_coverage: BashCoverage.new('spec/bin/agent_worktree_done_spec.rb') do
  include ThrowawayRepository

  let(:script) { File.join(ScriptSandbox::REPO, 'bin/agent-worktree-done') }
  let(:worktree) { worktree_path('fix-it') }

  before do
    make_repository
    git('worktree', 'add', '-q', '-b', 'agent/fix-it', worktree, 'main')
    sandbox.fake('dropdb')
  end

  def run(*, chdir: repo) = sandbox.run(script, *, env: git_env, chdir: chdir)

  describe 'builder mode (<task-name>)' do
    it 'removes the worktree, drops both databases, keeps the branch, and says how to merge it' do
      commit({ 'app.rb' => "1\n" }, chdir: worktree)
      commit({ 'app.rb' => "2\n" }, chdir: worktree)

      result = run('fix-it')

      expect(result).to be_success, result.output
      expect(File).not_to exist(worktree)
      expect(branches).to include('agent/fix-it')
      expect(sandbox.call_lines).to eq(['dropdb --if-exists comeals_test_fix_it',
                                        'dropdb --if-exists comeals_admin_e2e_fix_it'])
      expect(result.output).to eq(<<~OUT)
        Removed .claude/worktrees/fix-it and dropped comeals_test_fix_it (and comeals_admin_e2e_fix_it if it existed).
        Branch agent/fix-it still has 2 commit(s) that main does not:
          merge it:   git merge agent/fix-it && git branch -d agent/fix-it
          discard it: git branch -D agent/fix-it
      OUT
    end

    it 'reads TEST_DB_SUFFIX from the worktree .env when that file is present' do
      File.write(File.join(worktree, '.env'), "PUSHER_KEY=x\nTEST_DB_SUFFIX=_custom_from_env\n")

      result = run('fix-it')

      expect(result).to be_success, result.output
      expect(sandbox.call_lines).to eq(['dropdb --if-exists comeals_test_custom_from_env',
                                        'dropdb --if-exists comeals_admin_e2e_custom_from_env'])
    end

    it 'says the branch can be deleted when main has all of it' do
      result = run('fix-it')

      expect(result).to be_success, result.output
      expect(result.output).to end_with('Branch agent/fix-it has nothing main lacks; delete it with: ' \
                                        "git branch -d agent/fix-it\n")
    end

    # A worktree that is on another branch: there is no agent/<name> to count.
    it 'counts nothing ahead when there is no branch of that name' do
      git('worktree', 'add', '-q', '-b', 'other-branch', worktree_path('odd'), 'main')

      result = run('odd')

      expect(result).to be_success, result.output
      expect(File).not_to exist(worktree_path('odd'))
      expect(result.output).to include('Branch agent/odd has nothing main lacks')
    end

    it 'refuses, and removes nothing, while the worktree has uncommitted changes' do
      File.write(File.join(worktree, 'new.rb'), "1\n")

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        The worktree at .claude/worktrees/fix-it has uncommitted changes:
        ?? new.rb
        Commit them there (or discard them on purpose), then rerun this.
      OUT
      expect(File).to exist(File.join(worktree, 'new.rb'))
      expect(sandbox.calls).to be_empty
    end

    it 'refuses when there is no worktree of that name' do
      result = run('other')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq("No worktree at .claude/worktrees/other.\n")
    end

    it 'refuses to run from inside a worktree' do
      result = run('fix-it', chdir: worktree)

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq("Run this from the main checkout, not from inside a worktree.\n")
      expect(File).to exist(worktree)
    end

    it 'refuses and changes nothing when another worktree has the same TEST_DB_SUFFIX' do
      other = worktree_path('other')
      git('worktree', 'add', '-q', '-b', 'agent/other', other, 'main')
      File.write(File.join(other, '.env'), "TEST_DB_SUFFIX=_shared_suffix\n")
      File.write(File.join(worktree, '.env'), "TEST_DB_SUFFIX=_shared_suffix\n")

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include("another checkout at #{other} also uses TEST_DB_SUFFIX=_shared_suffix",
                                       'Nothing was changed.')
      expect(File).to exist(worktree)
      expect(sandbox.calls).to be_empty
    end

    ['', 'no_leading_underscore', '_Bad-Name'].each do |bad_suffix|
      it "refuses and changes nothing when .env has TEST_DB_SUFFIX=#{bad_suffix.inspect}" do
        File.write(File.join(worktree, '.env'), "TEST_DB_SUFFIX=#{bad_suffix}\n")

        result = run('fix-it')

        expect(result.exitstatus).to eq(1)
        expect(result.output).to include("TEST_DB_SUFFIX is '#{bad_suffix}', which is not valid.",
                                         'Nothing was changed.')
        expect(File).to exist(worktree)
        expect(sandbox.calls).to be_empty
      end
    end

    it 'refuses and changes nothing when the main checkout .env has the same TEST_DB_SUFFIX' do
      File.write(File.join(repo, '.env'), "TEST_DB_SUFFIX=_fix_it\n")

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include("#{repo} also uses TEST_DB_SUFFIX=_fix_it", 'Nothing was changed.')
      expect(File).to exist(worktree)
      expect(sandbox.calls).to be_empty
    end

    it 'refuses and changes nothing when another worktree has an unreadable .env' do
      other = worktree_path('other')
      git('worktree', 'add', '-q', '-b', 'agent/other', other, 'main')
      other_env = File.join(other, '.env')
      File.write(other_env, "TEST_DB_SUFFIX=_fix_it\n")
      File.chmod(0o000, other_env)

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include("cannot read #{other_env}", 'Nothing was changed.')
      expect(File).to exist(worktree)
      expect(sandbox.calls).to be_empty
    ensure
      File.chmod(0o644, other_env) if other_env && File.exist?(other_env)
    end

    it 'refuses and changes nothing when the worktree own .env is unreadable' do
      own_env = File.join(worktree, '.env')
      File.write(own_env, "TEST_DB_SUFFIX=_custom_unread\n")
      File.chmod(0o000, own_env)

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include('cannot read .claude/worktrees/fix-it/.env', 'Nothing was changed.')
      expect(File).to exist(worktree)
      expect(sandbox.calls).to be_empty
    ensure
      File.chmod(0o644, own_env) if own_env && File.exist?(own_env)
    end

    it 'succeeds without python3 when the name does not need hashing' do
      File.delete(File.join(sandbox.dir, 'safebin', 'python3'))

      result = run('fix-it')

      expect(result).to be_success, result.output
      expect(File).not_to exist(worktree)
      expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_fix_it',
                                                  'dropdb --if-exists comeals_admin_e2e_fix_it'])
    end

    # See the same example in agent_worktree_spec.rb: from a folder inside
    # the main checkout, git prints the two folders in different forms.
    it 'works from a folder inside the main checkout' do
      FileUtils.mkdir_p(File.join(repo, 'app'))

      result = run('fix-it', chdir: File.join(repo, 'app'))

      expect(result).to be_success, result.output
      expect(File).not_to exist(worktree)
    end
  end

  describe 'check-run mode (--check-run <run>)' do
    it 'removes a -check worktree with probe files, drops its databases, deletes the branch, and never runs rm' do
      check_wt = worktree_path('probe-check')
      git('worktree', 'add', '-q', '-b', 'foreman/probe-check', check_wt, 'main')
      File.write(File.join(check_wt, '.env'), "TEST_DB_SUFFIX=_probe_check\n")
      File.write(File.join(check_wt, 'probe_notes.txt'), "leftover\n")
      File.write(File.join(check_wt, 'README.md'), "dirty tracked file\n")

      result = run('--check-run', 'probe-check')

      expect(result).to be_success, result.output
      expect(File).not_to exist(check_wt)
      expect(branches).not_to include('foreman/probe-check')
      expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_probe_check',
                                                  'dropdb --if-exists comeals_admin_e2e_probe_check'])
      expect(sandbox.calls_to('rm')).to be_empty
      expect(result.output).to include('Cleaned up check run probe-check')
    end

    it 'cleans up a -review worktree' do
      review_wt = worktree_path('audit-review')
      git('worktree', 'add', '-q', '-b', 'foreman/audit-review', review_wt, 'main')
      File.write(File.join(review_wt, '.env'), "TEST_DB_SUFFIX=_audit_review\n")

      result = run('--check-run', 'audit-review')

      expect(result).to be_success, result.output
      expect(File).not_to exist(review_wt)
      expect(branches).not_to include('foreman/audit-review')
      expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_audit_review',
                                                  'dropdb --if-exists comeals_admin_e2e_audit_review'])
    end

    it 'drops the exact databases bin/agent-worktree created when the worktree is already gone' do
      long_name = "v1.2_#{'a' * 53}-check"
      expect(long_name.length).to eq(64)
      check_wt = worktree_path(long_name)
      git('worktree', 'add', '-q', '-b', "foreman/#{long_name}", check_wt, 'main')

      sandbox.fake('bundle')
      sandbox.fake('npm')
      setup_out, setup_status = Open3.capture2e(sandbox.send(:base_env).merge(git_env),
                                                File.join(ScriptSandbox::REPO, 'bin/agent-worktree'),
                                                '--setup', chdir: check_wt, unsetenv_others: true)
      expect(setup_status).to be_success, setup_out
      expected_suffix = File.read(File.join(check_wt, '.env'))[/^TEST_DB_SUFFIX=(.+)$/, 1]

      git('worktree', 'remove', '--force', check_wt)

      result = run('--check-run', long_name)

      expect(result).to be_success, result.output
      expect(branches).not_to include("foreman/#{long_name}")
      expect(sandbox.call_lines('dropdb')).to eq(["dropdb --if-exists comeals_test#{expected_suffix}",
                                                  "dropdb --if-exists comeals_admin_e2e#{expected_suffix}"])
    end

    it 'refuses when the worktree is on a builder branch ending in -check and changes nothing' do
      builder_wt = worktree_path('some-check')
      git('worktree', 'add', '-q', '-b', 'agent/some-check', builder_wt, 'main')
      File.write(File.join(builder_wt, 'README.md'), "edited\n")
      File.write(File.join(builder_wt, 'wip.txt'), "uncommitted\n")

      result = run('--check-run', 'some-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        Refusing --check-run for 'some-check': .claude/worktrees/some-check is on branch 'agent/some-check', not 'foreman/some-check'.
        For a builder worktree, run: bin/agent-worktree-done some-check
      OUT
      expect(File).to exist(File.join(builder_wt, 'wip.txt'))
      expect(File.read(File.join(builder_wt, 'README.md'))).to eq("edited\n")
      expect(branches).to include('agent/some-check')
      expect(sandbox.calls).to be_empty
    end

    it 'refuses when the check worktree is detached (no branch) and changes nothing' do
      detached_wt = worktree_path('detached-check')
      git('worktree', 'add', '-q', '--detach', detached_wt, 'main')
      File.write(File.join(detached_wt, '.env'), "TEST_DB_SUFFIX=_detached_check\n")
      File.write(File.join(detached_wt, 'notes.txt'), "keep\n")

      result = run('--check-run', 'detached-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        Refusing --check-run for 'detached-check': .claude/worktrees/detached-check is not on branch 'foreman/detached-check' (detached HEAD).
        For a builder worktree, run: bin/agent-worktree-done detached-check
      OUT
      expect(File).to exist(File.join(detached_wt, 'notes.txt'))
      expect(sandbox.calls).to be_empty
    end

    it 'refuses and changes nothing when another worktree has the same TEST_DB_SUFFIX' do
      other = worktree_path('other-builder')
      git('worktree', 'add', '-q', '-b', 'agent/other-builder', other, 'main')
      File.write(File.join(other, '.env'), "TEST_DB_SUFFIX=_other_builder\n")
      check_wt = worktree_path('hijack-check')
      git('worktree', 'add', '-q', '-b', 'foreman/hijack-check', check_wt, 'main')
      File.write(File.join(check_wt, '.env'), "TEST_DB_SUFFIX=_other_builder\n")

      result = run('--check-run', 'hijack-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include("another checkout at #{other} also uses TEST_DB_SUFFIX=_other_builder",
                                       'Nothing was changed.')
      expect(File).to exist(check_wt)
      expect(branches).to include('foreman/hijack-check')
      expect(sandbox.calls).to be_empty
    end

    it 'refuses and changes nothing when .env has an empty TEST_DB_SUFFIX' do
      check_wt = worktree_path('empty-check')
      git('worktree', 'add', '-q', '-b', 'foreman/empty-check', check_wt, 'main')
      File.write(File.join(check_wt, '.env'), "TEST_DB_SUFFIX=\n")

      result = run('--check-run', 'empty-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include("TEST_DB_SUFFIX is '', which is not valid.",
                                       'Nothing was changed.')
      expect(File).to exist(check_wt)
      expect(branches).to include('foreman/empty-check')
      expect(sandbox.calls).to be_empty
    end

    it 'prunes the stale git record and deletes the branch when the folder was removed without git' do
      vanished_wt = worktree_path('vanished-check')
      git('worktree', 'add', '-q', '-b', 'foreman/vanished-check', vanished_wt, 'main')
      FileUtils.remove_entry(vanished_wt)

      result = run('--check-run', 'vanished-check')

      expect(result).to be_success, result.output
      expect(branches).not_to include('foreman/vanished-check')
      expect(git('worktree', 'list')).not_to include('vanished-check')
      expect(git('worktree', 'list')).to include('.claude/worktrees/fix-it')
      expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_vanished_check',
                                                  'dropdb --if-exists comeals_admin_e2e_vanished_check'])
    end

    it 'refuses when the folder is gone and git still lists the worktree on agent/<run>' do
      stale_wt = worktree_path('stale-builder-check')
      git('worktree', 'add', '-q', '-b', 'agent/stale-builder-check', stale_wt, 'main')
      FileUtils.remove_entry(stale_wt)

      result = run('--check-run', 'stale-builder-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        Refusing --check-run for 'stale-builder-check': .claude/worktrees/stale-builder-check is on branch 'agent/stale-builder-check', not 'foreman/stale-builder-check'.
        For a builder worktree, run: bin/agent-worktree-done stale-builder-check
      OUT
      expect(git('worktree', 'list')).to include('.claude/worktrees/stale-builder-check')
      expect(branches).to include('agent/stale-builder-check')
      expect(sandbox.calls).to be_empty
    end

    it 'refuses when the folder is gone and git still lists the worktree as detached HEAD' do
      stale_wt = worktree_path('stale-detached-check')
      git('worktree', 'add', '-q', '--detach', stale_wt, 'main')
      FileUtils.remove_entry(stale_wt)

      result = run('--check-run', 'stale-detached-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        Refusing --check-run for 'stale-detached-check': .claude/worktrees/stale-detached-check is not on branch 'foreman/stale-detached-check' (detached HEAD).
        For a builder worktree, run: bin/agent-worktree-done stale-detached-check
      OUT
      expect(git('worktree', 'list')).to include('.claude/worktrees/stale-detached-check')
      expect(sandbox.calls).to be_empty
    end

    it 'refuses and leaves the folder alone when it exists on disk but git does not list a worktree there' do
      git('branch', 'foreman/unlisted-check', 'main')
      unlisted_wt = worktree_path('unlisted-check')
      FileUtils.mkdir_p(unlisted_wt)
      File.write(File.join(unlisted_wt, '.env'), "TEST_DB_SUFFIX=_unlisted_check\n")
      File.write(File.join(unlisted_wt, 'wip.txt'), "keep me\n")

      result = run('--check-run', 'unlisted-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        Refusing --check-run for 'unlisted-check': .claude/worktrees/unlisted-check exists on disk, but git does not list a worktree there.
        Leaving .claude/worktrees/unlisted-check alone. Nothing was changed.
      OUT
      expect(File.read(File.join(unlisted_wt, 'wip.txt'))).to eq("keep me\n")
      expect(branches).to include('foreman/unlisted-check')
      expect(sandbox.calls).to be_empty
    end

    it 'refuses and changes nothing when the main checkout .env has the same TEST_DB_SUFFIX' do
      File.write(File.join(repo, '.env'), "TEST_DB_SUFFIX=_main_shared\n")
      check_wt = worktree_path('main-dup-check')
      git('worktree', 'add', '-q', '-b', 'foreman/main-dup-check', check_wt, 'main')
      File.write(File.join(check_wt, '.env'), "TEST_DB_SUFFIX=_main_shared\n")

      result = run('--check-run', 'main-dup-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include("#{repo} also uses TEST_DB_SUFFIX=_main_shared", 'Nothing was changed.')
      expect(File).to exist(check_wt)
      expect(branches).to include('foreman/main-dup-check')
      expect(sandbox.calls).to be_empty
    end

    it 'refuses and changes nothing when another worktree has an unreadable .env' do
      other = worktree_path('unreadable-other')
      git('worktree', 'add', '-q', '-b', 'agent/unreadable-other', other, 'main')
      other_env = File.join(other, '.env')
      File.write(other_env, "TEST_DB_SUFFIX=_secret_shared\n")
      File.chmod(0o000, other_env)
      check_wt = worktree_path('secret-check')
      git('worktree', 'add', '-q', '-b', 'foreman/secret-check', check_wt, 'main')
      File.write(File.join(check_wt, '.env'), "TEST_DB_SUFFIX=_secret_shared\n")

      result = run('--check-run', 'secret-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include("cannot read #{other_env}", 'Nothing was changed.')
      expect(File).to exist(check_wt)
      expect(branches).to include('foreman/secret-check')
      expect(sandbox.calls).to be_empty
    ensure
      File.chmod(0o644, other_env) if other_env && File.exist?(other_env)
    end

    it 'refuses and changes nothing when the check worktree own .env is unreadable' do
      check_wt = worktree_path('own-unread-check')
      git('worktree', 'add', '-q', '-b', 'foreman/own-unread-check', check_wt, 'main')
      own_env = File.join(check_wt, '.env')
      File.write(own_env, "TEST_DB_SUFFIX=_custom_unread\n")
      File.chmod(0o000, own_env)

      result = run('--check-run', 'own-unread-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include('cannot read .claude/worktrees/own-unread-check/.env', 'Nothing was changed.')
      expect(File).to exist(check_wt)
      expect(branches).to include('foreman/own-unread-check')
      expect(sandbox.calls).to be_empty
    ensure
      File.chmod(0o644, own_env) if own_env && File.exist?(own_env)
    end

    it 'succeeds without python3 when .env already gives TEST_DB_SUFFIX for a hashed name' do
      check_wt = worktree_path('v1.2-env-check')
      git('worktree', 'add', '-q', '-b', 'foreman/v1.2-env-check', check_wt, 'main')
      File.write(File.join(check_wt, '.env'), "TEST_DB_SUFFIX=_v1_2_env_check__0123456789abcdef\n")
      File.delete(File.join(sandbox.dir, 'safebin', 'python3'))

      result = run('--check-run', 'v1.2-env-check')

      expect(result).to be_success, result.output
      expect(File).not_to exist(check_wt)
      expect(branches).not_to include('foreman/v1.2-env-check')
    end

    it 'refuses with a clear message before changing anything when python3 is missing and hashing is needed' do
      check_wt = worktree_path('v1.2-hash-check')
      git('worktree', 'add', '-q', '-b', 'foreman/v1.2-hash-check', check_wt, 'main')
      File.delete(File.join(sandbox.dir, 'safebin', 'python3'))

      result = run('--check-run', 'v1.2-hash-check')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include('python3 is required by bin/agent-worktree-done',
                                       "build the database suffix for 'v1.2-hash-check'")
      expect(File).to exist(check_wt)
      expect(branches).to include('foreman/v1.2-hash-check')
      expect(sandbox.calls).to be_empty
    end

    it 'drops the databases cleanly when both the worktree and branch are already gone' do
      result = run('--check-run', 'archived-check')

      expect(result).to be_success, result.output
      expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_archived_check',
                                                  'dropdb --if-exists comeals_admin_e2e_archived_check'])
    end

    it 'refuses to delete foreman/<run> when it has commits that main lacks' do
      check_wt = worktree_path('saved-check')
      git('worktree', 'add', '-q', '-b', 'foreman/saved-check', check_wt, 'main')
      commit({ 'notes.rb' => "1\n" }, chdir: check_wt)

      result = run('--check-run', 'saved-check')

      expect(result.exitstatus).not_to eq(0)
      expect(branches).to include('foreman/saved-check')
    end

    %w[fix-build fix-it check review].each do |bad_name|
      it "refuses --check-run for #{bad_name.inspect} and changes nothing" do
        wt = worktree_path(bad_name)
        git('worktree', 'add', '-q', '-b', "foreman/#{bad_name}", wt, 'main') unless File.exist?(wt)

        result = run('--check-run', bad_name)

        expect(result.exitstatus).to eq(1)
        expect(result.output).to eq(<<~OUT)
          Refusing --check-run for '#{bad_name}': a check run name must end in -check or -review.
          For a builder worktree, run: bin/agent-worktree-done #{bad_name}
        OUT
        expect(sandbox.calls).to be_empty
        expect(File).to exist(wt)
        expect(branches).to include(bad_name == 'fix-it' ? 'agent/fix-it' : "foreman/#{bad_name}")
      end
    end

    it 'refuses --check-run from inside a worktree' do
      result = run('--check-run', 'probe-check', chdir: worktree)

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq("Run this from the main checkout, not from inside a worktree.\n")
    end
  end

  [[], %w[two names], ['Fix-It'], ['--check-run'], ['--check-run', 'Bad-check'],
   ['--check-run', "#{'a' * 59}-check"], ['--check-run', '..-check'], ['--check-run', '.dot-check'],
   ['--check-run', '--check'], ['--check-run', '-check'], ['--check-run', '-review'],
   ['--check-run', '_under-check']].each do |args|
    it "prints the usage for #{args.inspect}" do
      result = run(*args)

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        usage: bin/agent-worktree-done <task-name>
               bin/agent-worktree-done --check-run <run>
      OUT
    end
  end
end
