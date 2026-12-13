# frozen_string_literal: true

require 'rails_helper'

# bin/lib/playwright-docker, which CI's browser jobs use to run the
# browsers in Playwright's Docker image instead of installing Ubuntu
# packages with apt (#252). Docker, node, curl, sleep and the wrapped
# command are fakes here.
RSpec.describe 'bin/lib/playwright-docker', bash_coverage: BashCoverage.new('spec/bin/playwright_docker_spec.rb') do
  include_context 'with a script sandbox'

  let(:image) { 'mcr.microsoft.com/playwright:v1.58.2-noble' }

  before do
    sandbox.link('bin/lib/playwright_image.sh')
    sandbox.fake_script('bin/playwright-pull')
    sandbox.fake('node', 'echo 1.58.2')
    sandbox.fake('curl')
    sandbox.fake('sleep')
    docker(running: 'true')
    sandbox.fake('npm', notes: %w[PW_TEST_CONNECT_WS_ENDPOINT])
  end

  def docker(running:, present: false)
    inspect_cmd = present ? 'echo \'[{"Id":"sha256:abc"}]\'; echo "inspect err" >&2; exit 0' : 'exit 1'
    sandbox.fake('docker', sandbox.answers({ 'image inspect *' => inspect_cmd,
                                             'run *' => 'echo c0ffee',
                                             'inspect *' => "echo #{running}",
                                             'logs *' => 'echo "the server log"' }))
  end

  def pull(minutes = 5) = "bin/playwright-pull #{minutes} 30 #{image}"

  def check(minutes = 5) = "bin/playwright-pull --check #{minutes}"

  def run(*, env: {}) = sandbox.run_script('bin/lib/playwright-docker', *, env:)

  it 'does not pull when the image is already on the machine' do
    docker(running: 'true', present: true)

    result = run('npm', 'test')

    expect(result.exitstatus).to eq(0), result.out + result.err
    expect(result.out).to include("Playwright image #{image} is already on this machine.")
    expect(result.out).not_to include('sha256:abc')
    expect(result.err).not_to include('inspect err')
    expect(sandbox.call_lines('bin/playwright-pull')).to eq([check])
    expect(sandbox.call_lines('docker')).to include("docker image inspect #{image}")
    expect(sandbox.call_lines('docker').grep(/\Adocker pull /)).to be_empty
  end

  it 'starts the browser server in the image that matches the Playwright version, then runs the command' do
    result = run('npm', 'run', 'test:e2e')

    expect(result.exitstatus).to eq(0), result.out + result.err
    expect(result.out).to include("Pulling #{image}...")
    expect(sandbox.call_lines('node')).to eq(
      ["node -p require('#{sandbox.root}/package-lock.json').packages['node_modules/@playwright/test'].version"]
    )
    expect(sandbox.call_lines('docker')).to eq(
      ["docker image inspect #{image}",
       'docker run --detach --init --ipc=host --network=host --user pwuser ' \
       "-v #{sandbox.root}:/work:ro -w /work #{image} " \
       'node node_modules/@playwright/test/cli.js run-server --host 127.0.0.1 --port 3039 --unsafe',
       'docker rm --force c0ffee']
    )
    expect(sandbox.call_lines('bin/playwright-pull')).to eq([check, pull])
    npm = sandbox.calls_to('npm').sole
    expect(npm.args).to eq(%w[run test:e2e])
    expect(npm.env).to eq('PW_TEST_CONNECT_WS_ENDPOINT' => 'ws://127.0.0.1:3039/')
  end

  it 'takes another port from PLAYWRIGHT_SERVER_PORT' do
    run('npm', 'test', env: { 'PLAYWRIGHT_SERVER_PORT' => '4100' })

    expect(sandbox.call_lines('curl').uniq).to eq(['curl -s -o /dev/null http://127.0.0.1:4100/'])
    expect(sandbox.calls_to('npm').sole.env).to eq('PW_TEST_CONNECT_WS_ENDPOINT' => 'ws://127.0.0.1:4100/')
  end

  it 'waits for the server to answer before it runs the command' do
    counter = File.join(sandbox.dir, 'curls')
    # Not up for the first two tries.
    sandbox.fake('curl', "echo x >> #{counter}; [ \"$(wc -l < #{counter})\" -gt 2 ]")

    result = run('npm', 'test')

    expect(result.exitstatus).to eq(0), result.out + result.err
    expect(sandbox.calls_to('curl').size).to eq(4) # three in the loop, one after it
    expect(sandbox.calls_to('sleep').size).to eq(2)
    expect(sandbox.calls_to('npm').size).to eq(1)
  end

  it 'stops, with the server output, when the container stops before the server answers' do
    sandbox.fake('curl', 'exit 7')
    docker(running: 'false')

    result = run('npm', 'test')

    expect(result.exitstatus).to eq(1)
    expect(result.err).to eq("The browser server stopped before it answered. Its output:\nthe server log\n")
    expect(sandbox.calls_to('npm')).to be_empty
    expect(sandbox.call_lines('docker').last).to eq('docker rm --force c0ffee')
  end

  it 'stops, with the server output, when the server has not answered after a minute' do
    sandbox.fake('curl', 'exit 7')

    result = run('npm', 'test')

    expect(result.exitstatus).to eq(1)
    expect(result.err).to eq(
      "The browser server did not answer on port 3039 within a minute. Its output:\nthe server log\n"
    )
    expect(sandbox.calls_to('sleep').size).to eq(60)
    expect(sandbox.calls_to('npm')).to be_empty
  end

  # bin/playwright-pull exits 124 when it stopped the pull.
  it 'tries the pull once more when the first try fails' do
    counter = File.join(sandbox.dir, 'pulls')
    retry_pull = "echo x >> #{counter}; [ \"$(wc -l < #{counter})\" -gt 1 ] || exit 124"
    sandbox.fake_script('bin/playwright-pull', sandbox.answers({ '--check *' => 'exit 0' }, otherwise: retry_pull))

    result = run('npm', 'test')

    expect(result.exitstatus).to eq(0), result.out + result.err
    expect(sandbox.call_lines('bin/playwright-pull')).to eq([check, pull, pull])
    expect(result.err).to eq("docker pull #{image} failed or ran out of time (5m) on try 1 of 2.\n")
    expect(sandbox.calls_to('npm').size).to eq(1)
  end

  it 'stops, naming the image, when both pulls fail' do
    sandbox.fake_script('bin/playwright-pull', sandbox.answers({ '--check *' => 'exit 0' }, otherwise: 'exit 124'))

    result = run('npm', 'test', env: { 'PLAYWRIGHT_PULL_MINUTES' => '2' })

    expect(result.exitstatus).to eq(1)
    expect(sandbox.call_lines('bin/playwright-pull')).to eq([check(2), pull(2), pull(2)])
    expect(result.err).to eq(<<~ERR)
      docker pull #{image} failed or ran out of time (2m) on try 1 of 2.
      docker pull #{image} failed or ran out of time (2m) on try 2 of 2.
      Could not pull #{image} after 2 tries.
    ERR
    expect(sandbox.call_lines('docker')).to eq(["docker image inspect #{image}"])
    expect(sandbox.calls_to('npm')).to be_empty
  end

  it 'stops at once with no second try when a signal ends bin/playwright-pull or it refuses its arguments' do
    [130, 143, 2].each do |code|
      sandbox.fake_script('bin/playwright-pull',
                          sandbox.answers({ '--check *' => 'exit 0' }, otherwise: "exit #{code}"))

      result = run('npm', 'test')

      expect(result.exitstatus).to eq(code)
      expect(result.err).to eq('')
    end
    expect(sandbox.call_lines('bin/playwright-pull')).to eq([check, pull] * 3)
    expect(sandbox.calls_to('npm')).to be_empty
  end

  it 'stops before calling docker when bin/playwright-pull --check refuses PLAYWRIGHT_PULL_MINUTES' do
    sandbox.fake_script('bin/playwright-pull',
                        sandbox.answers({ '--check *' => 'echo "PLAYWRIGHT_PULL_MINUTES bad" >&2; exit 2' }))

    result = run('npm', 'test', env: { 'PLAYWRIGHT_PULL_MINUTES' => 'bad' })

    expect(result.exitstatus).to eq(2)
    expect(result.err).to eq("PLAYWRIGHT_PULL_MINUTES bad\n")
    expect(sandbox.call_lines('bin/playwright-pull')).to eq(['bin/playwright-pull --check bad'])
    expect(sandbox.calls_to('docker')).to be_empty
    expect(sandbox.calls_to('npm')).to be_empty
  end

  context 'with the real bin/playwright-pull and node' do
    let(:sandbox) { new_sandbox(real: %w[node]) }

    before do
      File.delete(File.join(sandbox.fakebin, 'node'))
      File.delete(File.join(sandbox.root, 'bin/playwright-pull'))
      sandbox.link('bin/playwright-pull')
      sandbox.write('package-lock.json',
                    JSON.generate(packages: { 'node_modules/@playwright/test' => { version: '1.58.2' } }))
    end

    it 'stops a pull that runs longer than the limit and counts it as a failed try' do
      counter = File.join(sandbox.dir, 'pulls')
      # First pull sleeps past the limit so bin/playwright-pull ends it; second pull succeeds.
      # The limit is 0.02 minutes (1.2 seconds), so a busy machine still has time to start each fake pull.
      slow_first_pull = "echo x >> #{counter}; " \
                        "[ \"$(wc -l < #{counter})\" -gt 1 ] || exec #{sandbox.real('sleep')} 10"
      sandbox.fake('docker', sandbox.answers({ 'image inspect *' => 'exit 1',
                                               'pull *' => slow_first_pull,
                                               'run *' => 'echo c0ffee',
                                               'inspect *' => 'echo true' }))

      result = run('npm', 'test', env: { 'PLAYWRIGHT_PULL_MINUTES' => '0.02' })

      expect(result.exitstatus).to eq(0), result.out + result.err
      expect(sandbox.call_lines('docker').grep(/\Adocker pull /)).to eq(
        ["docker pull --quiet #{image}", "docker pull --quiet #{image}"]
      )
      expect(result.err).to eq("docker pull #{image} failed or ran out of time (0.02m) on try 1 of 2.\n")
      expect(sandbox.calls_to('npm').size).to eq(1)
    end

    def sandbox_env
      { 'PATH' => "#{sandbox.fakebin}:#{File.join(sandbox.dir, 'safebin')}",
        'HOME' => File.join(sandbox.dir, 'home'), 'TMPDIR' => File.join(sandbox.dir, 'tmp'),
        'SANDBOX_DIR' => sandbox.dir, 'SANDBOX_FAKEBIN' => sandbox.fakebin,
        'SANDBOX_ROOT' => sandbox.root, 'SANDBOX_UNKNOWN' => File.join(sandbox.dir, 'unknown.log') }
    end

    def wait_for_pids(pid_file)
      deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + 5.0
      sleep 0.02 until (File.exist?(pid_file) && !File.read(pid_file).strip.empty?) ||
                       Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline
      File.read(pid_file).split.map(&:to_i)
    end

    def cleanup_group(pid)
      begin
        Process.kill('KILL', -pid)
      rescue Errno::ESRCH
        nil
      end
      begin
        Process.waitpid(pid)
      rescue Errno::ECHILD
        nil
      end
    end

    def spawn_pull_in_group
      pull_log = File.join(sandbox.dir, 'pull-calls.log')
      pid_file = File.join(sandbox.dir, 'pull-pids.txt')
      # Fake docker logs each pull, writes its PID and parent (bin/playwright-pull) PID,
      # and waits until stopped by a signal.
      slow_pull = "echo pull >> #{pull_log.shellescape}; " \
                  "printf '%s %s\\n' \"$$\" \"$PPID\" > #{pid_file.shellescape}; " \
                  "exec #{sandbox.real('sleep')} 30"
      sandbox.fake('docker', sandbox.answers({ 'image inspect *' => 'exit 1', 'pull *' => slow_pull }))
      cmd = ". #{File.join(sandbox.root, 'bin/lib/playwright_image.sh').shellescape} && " \
            "ensure_playwright_image #{sandbox.root.shellescape}"
      opts = { chdir: sandbox.root, pgroup: true, unsetenv_others: true, %i[out err] => File::NULL }
      pid = Process.spawn(sandbox_env, sandbox.bash, '-c', cmd, **opts)
      begin
        docker_pid, pull_pid = wait_for_pids(pid_file)
      rescue StandardError
        cleanup_group(pid)
        raise
      end
      [pid, docker_pid, pull_pid, pull_log]
    end

    def wait_with_timeout(pid, seconds: 3.0)
      deadline = Process.clock_gettime(Process::CLOCK_MONOTONIC) + seconds
      loop do
        done, status = Process.waitpid2(pid, Process::WNOHANG)
        return status if done
        return nil if Process.clock_gettime(Process::CLOCK_MONOTONIC) > deadline

        sleep 0.02
      end
    end

    it 'ends every process in the group and starts no second pull on INT to the process group' do
      pid, _docker_pid, _pull_pid, pull_log = spawn_pull_in_group
      begin
        Process.kill('INT', -pid)
        status = wait_with_timeout(pid)

        expect(status).not_to be_nil
        expect { Process.kill(0, -pid) }.to raise_error(Errno::ESRCH)
        expect(File.readlines(pull_log).size).to eq(1)
      ensure
        cleanup_group(pid)
      end
    end

    it 'stops with a non-zero exit code and starts no second pull on TERM to bin/playwright-pull' do
      pid, docker_pid, pull_pid, pull_log = spawn_pull_in_group
      begin
        Process.kill('TERM', pull_pid)
        status = wait_with_timeout(pid)

        expect(status).not_to be_nil
        expect(status.exitstatus).not_to eq(0)
        expect { Process.kill(0, docker_pid) }.to raise_error(Errno::ESRCH)
        expect(File.readlines(pull_log).size).to eq(1)
      ensure
        cleanup_group(pid)
      end
    end

    it 'refuses invalid PLAYWRIGHT_PULL_MINUTES once before calling docker, whether the image is local or missing' do
      bad_values = ['0', 'abc', '-1', '1e3', '9' * 400, "0.#{'0' * 350}1"]
      [true, false].each do |present|
        docker(running: 'true', present:)
        bad_values.each do |bad|
          result = run('npm', 'test', env: { 'PLAYWRIGHT_PULL_MINUTES' => bad })

          expect(result.exitstatus).to eq(2)
          expect(result.err).to eq("PLAYWRIGHT_PULL_MINUTES must be a number above 0 (got: #{bad}).\n")
        end
      end
      expect(sandbox.calls_to('docker')).to be_empty
      expect(sandbox.calls_to('npm')).to be_empty
    end

    it 'accepts valid PLAYWRIGHT_PULL_MINUTES values including decimals, leading dot, and empty default' do
      docker(running: 'true', present: true)
      ['0.01', '5.', '.5', '99999', ''].each do |good|
        result = run('npm', 'test', env: { 'PLAYWRIGHT_PULL_MINUTES' => good })

        expect(result.exitstatus).to eq(0), "#{good.inspect}: #{result.out}#{result.err}"
      end
    end
  end

  it "fails with the command's exit status, and still removes the container" do
    sandbox.fake('npm', 'exit 3')

    result = run('npm', 'test')

    expect(result.exitstatus).to eq(3)
    expect(sandbox.call_lines('docker').last).to eq('docker rm --force c0ffee')
  end

  # The jobs that used to install the browsers' Ubuntu packages with apt
  # run them through this script now, so no apt step can stop them.
  it 'is how the CI browser jobs run their suites' do
    ci = YAML.safe_load_file(Rails.root.join('.github/workflows/ci.yml').to_s)
    runs = %w[node-e2e-tests integration-tests].index_with do |job|
      ci['jobs'][job]['steps'].filter_map { it['run'] }
    end

    expect(runs).to eq(
      'node-e2e-tests' => ['npm ci', 'bin/lib/playwright-docker npm run test:e2e',
                           'bin/lib/playwright-docker bin/visual-coverage'],
      'integration-tests' => ['npm ci', 'bin/rails db:schema:load', 'bin/lib/playwright-docker bin/test-integration']
    )
  end
end
