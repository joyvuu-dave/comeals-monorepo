# frozen_string_literal: true

require 'rails_helper'
require 'timeout'

# bin/agent-worktree makes a worktree for one agent task, or sets up an
# existing linked worktree (--setup), with its own test database and test
# ports. It runs here against a throwaway repository
# (spec/support/throwaway_repository.rb); bundle, npm and dropdb are fakes.
RSpec.describe 'bin/agent-worktree', bash_coverage: BashCoverage.new('spec/bin/agent_worktree_spec.rb') do
  include ThrowawayRepository

  let(:script) { File.join(ScriptSandbox::REPO, 'bin/agent-worktree') }

  before do
    make_repository
    sandbox.fake('bundle', notes: %w[RAILS_ENV])
    sandbox.fake('npm')
    sandbox.fake('dropdb')
  end

  def run(*, chdir: repo) = sandbox.run(script, *, env: git_env, chdir: chdir)

  # The first port of the task's block, the way the script picks it.
  def first_port(name)
    sum = Open3.capture2('cksum', stdin_data: name).first.split.first.to_i
    21_000 + ((sum % 100) * 10)
  end

  def env_file(name) = File.read(File.join(worktree_path(name), '.env'))

  def env_value(path, key) = File.read(File.join(path, '.env'))[/^#{key}=(.+)$/, 1]

  def add_linked_worktree(path, branch: nil, env_content: nil)
    if branch
      git('worktree', 'add', '-q', '-b', branch, path, 'main')
    else
      git('worktree', 'add', '-q', '--detach', path, 'main')
    end
    sandbox.write(File.join(path, '.env'), env_content) if env_content
    path
  end

  # Registers 100 linked worktrees claiming all 100 port blocks without paying
  # for 100 full checkouts. git worktree list --porcelain reads .git/worktrees.
  def claim_all_port_blocks
    head = git('rev-parse', 'main')
    100.times do |n|
      wt = worktree_path("other-#{n}")
      admin = File.join(repo, '.git', 'worktrees', "other-#{n}")
      sandbox.write(File.join(wt, '.env'), "TEST_PORT_INTEGRATION=#{21_000 + (n * 10)}\n")
      sandbox.write(File.join(wt, '.git'), "gitdir: #{admin}\n")
      sandbox.write(File.join(admin, 'gitdir'), "#{File.join(wt, '.git')}\n")
      sandbox.write(File.join(admin, 'HEAD'), "#{head}\n")
      sandbox.write(File.join(admin, 'commondir'), "../..\n")
    end
  end

  describe 'create mode (<task-name>)' do
    it 'makes the worktree at .claude/worktrees/<name> on a new branch from main, with its own database and ports' do
      File.write(File.join(repo, '.env'), "VITE_PUSHER_KEY=key\n")
      port = first_port('fix-it')

      result = run('fix-it')

      expect(result).to be_success, result.output
      worktree = worktree_path('fix-it')
      expect(worktree).to eq(File.join(repo, '.claude/worktrees/fix-it'))
      expect(git('status', '--porcelain')).to be_empty
      expect(git('rev-parse', '--abbrev-ref', 'HEAD', chdir: worktree)).to eq('agent/fix-it')
      expect(git('rev-parse', 'HEAD', chdir: worktree)).to eq(git('rev-parse', 'main'))
      expect(env_file('fix-it')).to eq(<<~ENV)
        VITE_PUSHER_KEY=key

        # Added by bin/agent-worktree: this worktree's own test database
        # and test-server ports. The admin e2e suite also uses its own
        # database, comeals_admin_e2e_fix_it (tests/admin/server.sh).
        TEST_DB_SUFFIX=_fix_it
        TEST_PORT_INTEGRATION=#{port}
        TEST_PORT_E2E=#{port + 1}
        TEST_PORT_ADMIN_E2E=#{port + 2}
      ENV
      expect(sandbox.calls.map { |call| [call.line, call.pwd, call.env] }).to eq(
        [['bundle install --quiet', worktree, {}],
         ['npm install --no-audit --no-fund --loglevel=error', worktree, {}],
         ['bundle exec rails db:test:prepare', worktree, { 'RAILS_ENV' => 'test' }]]
      )
      expect(result.output).to include("Ready. Work in #{worktree} on branch agent/fix-it.",
                                       'Tests here use comeals_test_fix_it',
                                       "ports #{port}-#{port + 2}", 'bin/agent-worktree-done fix-it')
    end

    it 'writes only its own lines to .env when the main checkout has none' do
      run('fix-it')

      expect(env_file('fix-it')).to start_with("\n# Added by bin/agent-worktree")
    end

    it 'takes the next block when another worktree already has the first one' do
      port = first_port('fix-it')
      add_linked_worktree(worktree_path('other'), env_content: "TEST_PORT_INTEGRATION=#{port}\n")

      run('fix-it')

      expect(env_file('fix-it')).to include("TEST_PORT_INTEGRATION=#{port + 10}\n")
    end

    # The port search asks git for every linked worktree, so a worktree
    # outside .claude/worktrees/ is still found.
    it 'finds used ports in a linked worktree outside .claude/worktrees/' do
      port = first_port('fix-it')
      elsewhere = File.join(sandbox.dir, 'elsewhere-worktree')
      add_linked_worktree(elsewhere, env_content: "TEST_PORT_INTEGRATION=#{port}\n")

      result = run('fix-it')

      expect(result).to be_success, result.output
      expect(env_file('fix-it')).to include("TEST_PORT_INTEGRATION=#{port + 10}\n")
    end

    it 'ignores a linked worktree that has no .env yet' do
      add_linked_worktree(worktree_path('bare'))

      result = run('fix-it')

      expect(result).to be_success, result.output
      expect(env_file('fix-it')).to include("TEST_PORT_INTEGRATION=#{first_port('fix-it')}\n")
    end

    it 'refuses and leaves nothing behind when another worktree has an unreadable .env' do
      port = first_port('fix-it')
      unreadable = add_linked_worktree(worktree_path('a-unreadable'), env_content: "TEST_PORT_INTEGRATION=#{port}\n")
      add_linked_worktree(worktree_path('z-readable'), env_content: "TEST_PORT_INTEGRATION=21000\n")
      env_path = File.join(unreadable, '.env')
      File.chmod(0o000, env_path)

      result = run('fix-it')

      expect(result.exitstatus).to eq(1), result.output
      expect(result.output).to include("Cannot read #{env_path} to check used ports.")
      expect(File).not_to exist(worktree_path('fix-it'))
      expect(branches).to eq(['main'])
      expect(sandbox.calls).to be_empty
    ensure
      File.chmod(0o644, env_path) if env_path && File.exist?(env_path)
    end

    # The blocks run from 21000 to 21990; after the last one comes the first.
    it 'goes back to the first block after the last one' do
      name = ('a'..'zz').find { |candidate| first_port(candidate) == 21_990 }
      add_linked_worktree(worktree_path('other'), env_content: "TEST_PORT_INTEGRATION=21990\n")

      run(name)

      expect(env_file(name)).to include("TEST_PORT_INTEGRATION=21000\n")
    end

    it 'refuses when every block is taken and leaves no worktree or branch behind' do
      claim_all_port_blocks

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include('No free port block: all 100 are claimed by existing worktrees.')
      expect(sandbox.calls).to be_empty
      expect(File).not_to exist(worktree_path('fix-it'))
      expect(git('worktree', 'list')).not_to include('fix-it')
      expect(branches).to eq(['main'])
    end

    it 'stops when git cannot make the worktree, for example when the branch is there already' do
      git('branch', 'agent/fix-it')

      result = run('fix-it')

      expect(result.exitstatus).not_to eq(0)
      expect(result.output).to include("a branch named 'agent/fix-it' already exists")
      expect(sandbox.calls).to be_empty
    end

    it 'cleans up the worktree, branch, and database when an install step fails' do
      sandbox.fake('npm', 'echo "network error" >&2; exit 1')

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include('bin/agent-worktree: npm install failed.',
                                       'Removing the incomplete worktree .claude/worktrees/fix-it.')
      expect(File).not_to exist(worktree_path('fix-it'))
      expect(branches).to eq(['main'])
      expect(sandbox.call_lines('dropdb')).to eq(['dropdb --if-exists comeals_test_fix_it'])
    end

    it 'refuses to run from inside a worktree' do
      run('first')

      result = run('second', chdir: worktree_path('first'))

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq("Run this from the main checkout, not from inside a worktree.\n")
      expect(branches).not_to include('agent/second')
    end

    [[], %w[two names], ['Fix-It'], ['-fix'], ['fix_it'], ['a' * 41]].each do |args|
      it "prints the usage for #{args.inspect}" do
        result = run(*args)

        expect(result.exitstatus).to eq(1)
        expect(result.output).to start_with('usage: bin/agent-worktree <task-name>')
        expect(branches).to eq(['main'])
      end
    end

    it 'takes a name of 40 characters' do
      expect(run('a' * 40)).to be_success
      suffix = env_value(worktree_path('a' * 40), 'TEST_DB_SUFFIX')
      expect("comeals_test#{suffix}_throwaway".bytesize).to eq(63)
    end

    # From a folder inside the main checkout, git prints the repository
    # folder as a full path for --git-dir and as a relative one for
    # --git-common-dir. Compared as text, the two differ, and the script
    # would take the main checkout for a worktree and refuse.
    it 'works from a folder inside the main checkout' do
      FileUtils.mkdir_p(File.join(repo, 'app'))

      result = run('fix-it', chdir: File.join(repo, 'app'))

      expect(result).to be_success, result.output
      expect(File).to exist(File.join(worktree_path('fix-it'), '.env'))
    end
  end

  describe 'setup mode (--setup)' do
    it 'sets up an existing linked worktree with .env, gems, node packages, and test database' do
      File.write(File.join(repo, '.env'), "VITE_PUSHER_KEY=key\n")
      wt = add_linked_worktree(worktree_path('probe-check'), branch: 'foreman/probe-check')
      port = first_port('probe-check')

      result = run('--setup', chdir: wt)

      expect(result).to be_success, result.output
      expect(env_file('probe-check')).to eq(<<~ENV)
        VITE_PUSHER_KEY=key

        # Added by bin/agent-worktree: this worktree's own test database
        # and test-server ports. The admin e2e suite also uses its own
        # database, comeals_admin_e2e_probe_check (tests/admin/server.sh).
        TEST_DB_SUFFIX=_probe_check
        TEST_PORT_INTEGRATION=#{port}
        TEST_PORT_E2E=#{port + 1}
        TEST_PORT_ADMIN_E2E=#{port + 2}
      ENV
      expect(sandbox.calls.map { |call| [call.line, call.pwd, call.env] }).to eq(
        [['bundle install --quiet', wt, {}],
         ['npm install --no-audit --no-fund --loglevel=error', wt, {}],
         ['bundle exec rails db:test:prepare', wt, { 'RAILS_ENV' => 'test' }]]
      )
      expect(result.output).to include("Ready. Work in #{wt} on branch foreman/probe-check.")
      expect(result.output).not_to include('bin/agent-worktree-done')
    end

    it 'refuses to run in the main checkout' do
      result = run('--setup', chdir: repo)

      expect(result.exitstatus).to eq(1)
      expect(result.output).to eq(<<~OUT)
        Run bin/agent-worktree --setup from inside a linked worktree, not the main checkout.
        To create a new worktree, run: bin/agent-worktree <task-name>
      OUT
      expect(sandbox.calls).to be_empty
    end

    ['Bad_Name', 'a' * 65, '..-check', '.dot-check', '--check', '_under-check'].each do |bad_name|
      it "refuses a worktree folder named #{bad_name.inspect}" do
        wt = add_linked_worktree(worktree_path(bad_name))

        result = run('--setup', chdir: wt)

        expect(result.exitstatus).to eq(1), "expected refusal for #{bad_name}, got: #{result.output}"
        expect(result.output).to include("The worktree folder name '#{bad_name}' is not valid for setup.",
                                         'start with a lowercase letter or digit')
        expect(sandbox.calls).to be_empty
      end
    end

    it 'changes nothing and does not add lines to .env when run a second time' do
      wt = add_linked_worktree(worktree_path('probe-check'), branch: 'foreman/probe-check')

      first = run('--setup', chdir: wt)
      expect(first).to be_success, first.output
      env_after_first = File.read(File.join(wt, '.env'))
      calls_after_first = sandbox.calls.size

      second = run('--setup', chdir: wt)

      expect(second).to be_success, second.output
      expect(File.read(File.join(wt, '.env'))).to eq(env_after_first)
      expect(File.read(File.join(wt, '.env')).scan(/^TEST_DB_SUFFIX=/).size).to eq(1)
      expect(File.read(File.join(wt, '.env')).scan(/^TEST_PORT_INTEGRATION=/).size).to eq(1)
      expect(sandbox.calls.size).to eq(calls_after_first)
      expect(second.output).to include('Already set up')
    end

    it 'names the failed step, keeps .env, and finishes cleanly on a retry without duplicating .env lines' do
      wt = add_linked_worktree(worktree_path('retry-check'), branch: 'foreman/retry-check')
      sandbox.fake('npm', 'echo "npm broke" >&2; exit 1')

      failed = run('--setup', chdir: wt)

      expect(failed.exitstatus).to eq(1)
      expect(failed.output).to include('bin/agent-worktree: npm install failed.',
                                       'Fix the problem above and rerun: bin/agent-worktree --setup')
      expect(File).to exist(File.join(wt, '.env'))
      env_after_failure = File.read(File.join(wt, '.env'))

      sandbox.fake('npm')
      retried = run('--setup', chdir: wt)

      expect(retried).to be_success, retried.output
      expect(File.read(File.join(wt, '.env'))).to eq(env_after_failure)
      expect(File.read(File.join(wt, '.env')).scan(/^TEST_DB_SUFFIX=/).size).to eq(1)
      expect(sandbox.calls_to('bundle').map(&:line)).to include('bundle exec rails db:test:prepare')
    end

    it 'gives valid, PostgreSQL-safe, collision-free database names for every Foreman run name shape' do
      names = [
        'foo-bar',
        'foo_bar',
        'foo.bar',
        'foo--bar',
        "#{'a' * 63}b",
        "#{'a' * 63}c",
        'v1.2_check-run.01',
        'a...'
      ]
      suffixes = names.map do |run_name|
        wt = add_linked_worktree(worktree_path(run_name))
        result = run('--setup', chdir: wt)
        expect(result).to be_success, "#{run_name}: #{result.output}"
        env_value(wt, 'TEST_DB_SUFFIX')
      end

      expect(suffixes.uniq.size).to eq(names.size)
      suffixes.each do |suffix|
        expect(suffix).to match(/\A_[a-z0-9_]+\z/)
        expect("comeals_test#{suffix}".bytesize).to be <= 63
        expect("comeals_admin_e2e#{suffix}".bytesize).to be <= 63
        expect("comeals_test#{suffix}_99".bytesize).to be <= 63
        expect("comeals_test#{suffix}_throwaway".bytesize).to be <= 63
      end
    end

    it 'refuses with a clear message before changing anything when python3 is missing' do
      File.delete(File.join(sandbox.dir, 'safebin', 'python3'))

      result = run('fix-it')

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include('python3 is required by bin/agent-worktree',
                                       'lock port selection and build database suffixes')
      expect(File).not_to exist(worktree_path('fix-it'))
      expect(branches).to eq(['main'])
      expect(sandbox.calls).to be_empty
    end
  end

  describe 'concurrent port allocation' do
    # Deterministically verifies that the kernel lock is held while reading
    # existing .env files and while committing the new .env, and is released
    # before bundle install runs.
    it 'holds a kernel lock across port search and .env write, and releases it before bundle install' do
      lock_file = File.join(repo, '.git', 'agent-worktree-ports.lock')
      log = File.join(sandbox.dir, 'lock-events.log')
      probe = <<~PY.strip
        import fcntl, sys
        f = open(sys.argv[1], "a")
        try:
          fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
          print(sys.argv[2] + ":unlocked")
        except BlockingIOError:
          print(sys.argv[2] + ":locked")
      PY

      add_linked_worktree(worktree_path('existing'), env_content: "TEST_PORT_INTEGRATION=21000\n")
      sandbox.fake('sed', <<~BASH)
        python3 -c #{probe.shellescape} #{lock_file.shellescape} sed >> #{log.shellescape}
        exec #{sandbox.real('sed').shellescape} "$@"
      BASH
      sandbox.fake('mv', <<~BASH)
        python3 -c #{probe.shellescape} #{lock_file.shellescape} mv >> #{log.shellescape}
        exec #{sandbox.real('mv').shellescape} "$@"
      BASH
      sandbox.fake('bundle', <<~BASH, notes: %w[RAILS_ENV])
        python3 -c #{probe.shellescape} #{lock_file.shellescape} bundle >> #{log.shellescape}
      BASH

      result = run('fix-it')

      expect(result).to be_success, result.output
      events = File.read(log).lines.map(&:strip)
      expect(events).to include('sed:locked', 'mv:locked', 'bundle:unlocked')
      expect(events).not_to include('sed:unlocked', 'mv:unlocked', 'bundle:locked')
    end

    # Runs two real bin/agent-worktree --setup processes at the same moment for
    # two names that hash to the same initial port block. A fake cksum holds
    # each process on its own go FIFO until both have reported arrival on
    # arrived.fifo, then releases both together with zero sleep. Every FIFO
    # stays open until both children exit, so neither child can block opening a
    # FIFO with zero writers.
    it 'gives two simultaneous setups with the same initial port hash two different port blocks' do
      target_port = first_port('race-a')
      second_name = (1..500).map { |i| "race-#{i}" }.find { |n| first_port(n) == target_port }
      expect(second_name).not_to be_nil

      wt_a = add_linked_worktree(worktree_path('race-a'))
      wt_b = add_linked_worktree(worktree_path(second_name))

      arrived = File.join(sandbox.dir, 'arrived.fifo')
      go_a = File.join(sandbox.dir, 'go-race-a.fifo')
      go_b = File.join(sandbox.dir, "go-#{second_name}.fifo")
      system('mkfifo', arrived, go_a, go_b) || raise('mkfifo failed')

      sandbox.fake('cksum', <<~BASH)
        out=$(#{sandbox.real('cksum').shellescape})
        name=$(basename "$PWD")
        printf '%s\\n' "$name" > #{arrived.shellescape}
        IFS= read -r _ < #{sandbox.dir.shellescape}/go-"$name".fifo
        printf '%s\\n' "$out"
      BASH

      env = sandbox.send(:base_env).merge(git_env)
      children = {}
      results = File.open(arrived, File::RDWR) do |arrived_io|
        File.open(go_a, File::RDWR) do |go_a_io|
          File.open(go_b, File::RDWR) do |go_b_io|
            Timeout.timeout(20) do
              children = [wt_a, wt_b].to_h do |wt|
                reader, writer = IO.pipe
                pid = Process.spawn(env, script, '--setup', chdir: wt, unsetenv_others: true,
                                                            pgroup: true, in: File::NULL, out: writer, err: writer)
                writer.close
                [pid, reader]
              end
              threads = children.map do |pid, reader|
                Thread.new { [reader.read, Process.wait2(pid).last] }
              end
              2.times { arrived_io.gets }
              go_a_io.write("go\n")
              go_a_io.flush
              go_b_io.write("go\n")
              go_b_io.flush
              threads.map(&:value)
            end
          end
        end
      end

      results.each { |out, status| expect(status).to be_success, out }

      ports = [wt_a, wt_b].map { |wt| env_value(wt, 'TEST_PORT_INTEGRATION').to_i }.sort
      expected_second = target_port >= 21_990 ? 21_000 : target_port + 10
      expect(ports).to eq([target_port, expected_second].sort)
    rescue Timeout::Error
      children.each_key do |pid|
        Process.kill('KILL', -pid)
      rescue Errno::ESRCH
        nil
      ensure
        begin
          Process.wait2(pid)
        rescue Errno::ECHILD
          nil
        end
      end
      raise 'Two simultaneous bin/agent-worktree --setup runs did not finish within 20 seconds'
    ensure
      children.each_value { |reader| reader.close unless reader.closed? }
    end
  end
end
