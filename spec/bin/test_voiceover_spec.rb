# frozen_string_literal: true

require 'rails_helper'

# bin/test-voiceover runs the VoiceOver tests through bin/test-integration.
# There is one VoiceOver per Mac, so a run holds a kernel lock while it
# runs, and a second run waits for it. Here bin/test-integration, uname
# and defaults are fakes; the lock is real.
RSpec.describe 'bin/test-voiceover', bash_coverage: BashCoverage.new('spec/bin/test_voiceover_spec.rb') do
  include_context 'with a script sandbox'

  let(:sandbox) { new_sandbox(real: %w[perl]) }
  let(:script) { sandbox.link('bin/test-voiceover') }
  let(:lock) { File.join(sandbox.dir, 'tmp', 'voiceover.lock') }

  before do
    sandbox.fake('uname', 'echo Darwin')
    sandbox.fake('defaults', 'echo 1')
    sandbox.fake_script('bin/test-integration', 'echo "ran with $INTEGRATION_RUNNER and $*"',
                        notes: %w[INTEGRATION_RUNNER])
  end

  def run_voiceover(*, wait: 0)
    sandbox.run(script, *, env: { 'VOICEOVER_LOCK' => lock, 'VOICEOVER_LOCK_WAIT' => wait.to_s })
  end

  it 'runs the VoiceOver tests through bin/test-integration when no other run holds the lock' do
    result = run_voiceover('-g', 'cook')

    expect(result).to be_success
    expect(result.output)
      .to include('ran with npx playwright test --config playwright.voiceover.config.js and -g cook')
  end

  it 'holds the lock while the tests run' do
    sandbox.fake_script('bin/test-integration', <<~BASH)
      perl -MFcntl=:flock -e 'open(my $l, ">>", shift); print flock($l, LOCK_EX | LOCK_NB) ? "free\\n" : "held\\n"' "$VOICEOVER_LOCK"
    BASH

    expect(run_voiceover.output).to include('held')
  end

  it 'gives up when another run holds the lock past the wait, and runs nothing' do
    File.open(lock, File::CREAT | File::WRONLY) do |file|
      file.flock(File::LOCK_EX)

      result = run_voiceover(wait: 0)

      expect(result).not_to be_success
      expect(result.output).to include("ERROR: another VoiceOver run still holds #{lock} after 0 seconds.")
    end
    expect(sandbox.call_lines('bin/test-integration')).to eq([])
  end

  it 'refuses to run where there is no VoiceOver' do
    sandbox.fake('uname', 'echo Linux')

    result = run_voiceover

    expect(result).not_to be_success
    expect(result.output).to include('ERROR: bin/test-voiceover needs macOS, where VoiceOver is.')
  end

  it 'refuses to run when VoiceOver does not allow AppleScript control' do
    sandbox.fake('defaults', 'exit 1')

    result = run_voiceover

    expect(result).not_to be_success
    expect(result.output).to include('Run: npx @guidepup/setup setup')
  end
end
