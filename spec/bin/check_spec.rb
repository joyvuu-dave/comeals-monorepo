# frozen_string_literal: true

require 'rails_helper'

# bin/check runs every test, linter and scanner and prints a summary. Here
# every tool it runs is a fake that answers like the real one, so these
# examples test the steps' own logic: what each one counts as a pass, a
# warning or a failure, what it prints, the summary, and the exit code.
# The sandbox holds the few files the script reads itself (the Gemfile,
# .env, the JS file list, app code for the grep steps).
RSpec.describe 'bin/check', bash_coverage: BashCoverage.new('spec/bin/check_spec.rb') do
  include_context 'with a script sandbox'

  let(:sandbox) { new_sandbox(real: %w[python3]) }
  let(:script) { sandbox.link('bin/check') }
  let(:esc) { "\e" }

  # What each tool says when all is well, by its arguments.
  let(:bundle_answers) do
    {
      'exec rails db:migrate:status' => reply("database: comeals_development\n\n up     20261019000000  Add thing\n"),
      'exec rubocop --parallel' => reply("Inspecting 512 files\n\n512 files inspected, no offenses detected\n"),
      'exec rubycritic *' => reply("Score: 84.61\n"),
      'exec brakeman --no-pager -q --ensure-no-obsolete-ignore-entries' => reply(''),
      'exec fasterer' => reply("NOTE: RubyParser warning\n120 files inspected, 0 offenses detected\n"),
      'exec rails routes' => reply("meals GET /meals(.:format) api/v1/meals#index\n"),
      'exec debride *' => reply("These methods MIGHT not be called:\n"),
      'exec database_consistency' => reply("NullConstraintChecker ok Meal date\n"),
      'exec srb tc' => reply("No errors! Great job.\n"),
      'exec bundle audit update' => reply("Updating ruby-advisory-db ...\nupdated ruby-advisory-db\n"),
      'exec bundle audit check' => reply("No vulnerabilities found\n"),
      'exec rspec' => reply("Randomized with seed 4242\n....\n\n4000 examples, 0 failures\n"),
      'exec rake test:generate_fixtures' => reply("Wrote 12 fixtures\n"),
      'exec annotaterb models' => reply("Model files unchanged.\n"),
      'outdated' => reply("Bundle up to date!\n")
    }
  end
  let(:npm_answers) do
    {
      'run lint' => reply("> comeals@2.0.0 lint\n> eslint .\n"),
      'run typecheck' => reply(''),
      'run format:check' => reply("Checking formatting...\nAll matched files use Prettier code style!\n"),
      'run build' => reply("built in 3.2s\n"),
      # Vitest colors its summary on CI, between the words and the counts.
      'run test:coverage' => reply("#{esc}[2m Test Files #{esc}[22m #{esc}[1m#{esc}[32m140 passed#{esc}[39m\n" \
                                   "#{esc}[2m      Tests #{esc}[22m #{esc}[1m#{esc}[32m1500 passed#{esc}[39m\n"),
      'run test:e2e' => reply("Running 300 tests\n  300 passed (2.0m)\n"),
      'run test:bin' => reply("✔ passes within budget\nℹ tests 7\nℹ pass 7\nℹ fail 0\n"),
      'outdated' => reply('')
    }
  end
  let(:curl_answers) do
    { '*/ruby/4.0.json' => reply('{"latest":"4.0.7"}'), '*/nodejs/24.json' => reply('{"latest":"24.21.0"}') }
  end
  let(:git_answers) { { 'status --porcelain -- tests/fixtures/' => reply('') } }

  def reply(text, status: 0) = "#{sandbox.says(text)}; exit #{status}"

  before do
    sandbox.link('bin/lib/output.sh')
    sandbox.write('Gemfile', "source 'https://rubygems.org'\n\nruby '4.0.7'\n")
    sandbox.write('package.json', %({\n  "name": "comeals",\n  "engines": { "node": "24.21.0", "npm": "11.6.0" }\n}\n))
    sandbox.write('.node-version', "24.21.0\n")
    sandbox.write('.debride_whitelist', "# why\nperform\n")
    sandbox.write('docs/agents/frontend-js-files.txt', "# the list\napp/frontend/src/old.jsx\n")
    sandbox.write('app/frontend/src/old.jsx')
    sandbox.write('app/frontend/src/new.ts')
    sandbox.write('app/models/community.rb', "def today = Time.zone.today\n")
    sandbox.write('app/models/meal.rb', "class Meal; end\n")
    sandbox.write('app/services/settlement.rb', "class Settlement; end\n")
    sandbox.write('app/controllers/api/meals_controller.rb', "class MealsController; end\n")
    sandbox.write('lib/tasks/billing.rake', "task :x\n")
    sandbox.write('db/seeds.rb', "Community.first\n")
    sandbox.fake('ruby', 'printf 4.0.7')
    sandbox.fake('node', 'echo v24.21.0')
    sandbox.fake('gitleaks')
    sandbox.fake_script('bin/tapioca')
    sandbox.fake_script('bin/dafny-verify', "echo 'Dafny program verifier finished with 4 verified, 0 errors'")
    sandbox.fake_script('bin/tla-check', "echo '14 cases gave the result they expect.'")
    sandbox.fake_script('bin/bundle-budget', "echo 'ok     first load: 180.7 KB gzipped (budget 190 KB)'")
    sandbox.fake_script('bin/npm-audit', "echo 'no vulnerabilities'")
    sandbox.fake_script('bin/visual-coverage', "echo 'Markup branches : 100%'")
    sandbox.fake_script('bin/test-integration', "echo '  95 passed (1.5m)'")
    sandbox.fake('uname', 'echo Darwin')
    sandbox.fake_script('bin/test-ios', "echo '==> Running integration tests...'; " \
                                        "echo '  ✓ iPhone 17, text 100%, login'; " \
                                        "echo '36 screens: 2 failed, 2 of them known (tests/ios/known_failures.txt). " \
                                        "Pictures: tmp/ios'")
    # Nobody has touched the Mac for 300 seconds.
    sandbox.fake('ioreg', "echo '    | |   \"HIDIdleTime\" = 300000000000'")
    sandbox.fake_script('bin/test-voiceover', "echo '  2 passed (1.5m)'", notes: %w[SKIP_BUILD])
  end

  # bundle, npm, git: answers that take the place of the passing ones.
  # curl: all of curl's answers.
  # steps: the step names to run only those, as CI does.
  def run_check(*steps, bundle: {}, npm: {}, curl: nil, git: {})
    sandbox.fake('bundle', sandbox.answers(bundle_answers.merge(bundle)), notes: %w[RAILS_ENV LOG_LEVEL COLOR])
    sandbox.fake('npm', sandbox.answers(npm_answers.merge(npm)), notes: %w[E2E_SKIP_BUILD])
    sandbox.fake('curl', sandbox.answers(curl || curl_answers, otherwise: 'exit 22'))
    sandbox.fake('git', sandbox.answers(git_answers.merge(git), otherwise: 'exit 1'))
    sandbox.run(script, *steps)
  end

  # The summary's line for one check, with its colored mark taken out.
  def summary_line(output, name)
    plain = output.gsub(/\e\[[0-9;]*m/, '')
    summary = plain[plain.index("  Summary\n")..]
    summary.lines.find { |line| line =~ /\A    . +#{Regexp.escape(name)} / }&.strip
  end

  # The lines a step printed, from its ==> heading to the next one.
  def step_output(output, title)
    plain = output.gsub(/\e\[[0-9;]*m/, '')
    start = plain.index("==> #{title}\n")
    finish = plain.index('==> ', start + 4) || plain.index('====', start)
    plain[start...finish]
  end

  describe 'when every check passes' do
    subject(:result) { run_check }

    it 'exits 0 and lists every check in the summary, in order' do
      expect(result).to be_success, result.output
      plain = result.output.gsub(/\e\[[0-9;]*m/, '')
      summary = plain[plain.index("  Summary\n")..].lines.grep(/\A    [✓✗⚠ℹ] /).map(&:rstrip)
      expect(summary).to eq([
                              '    ✓  Ruby version         4.0.7 (latest)',
                              '    ✓  Node version         24.21.0 (latest)',
                              '    ✓  Migrations           up to date',
                              '    ✓  RuboCop              512 files inspected, no offenses detected',
                              '    ✓  RubyCritic           Score: 84.61',
                              '    ✓  Brakeman             0 warnings',
                              '    ✓  Fasterer             120 files inspected, 0 offenses detected',
                              '    ✓  Debride              no suspects',
                              '    ✓  Database consistency models and schema agree',
                              '    ✓  ESLint               clean',
                              '    ✓  TypeScript           no type errors',
                              '    ✓  Sorbet               no type errors',
                              '    ✓  RBI files            up to date',
                              '    ✓  Dafny proofs         4 verified, 0 errors',
                              '    ✓  TLA+ models          14 cases gave the result they expect',
                              '    ✓  Prettier             all formatted',
                              '    ✓  TODO markers         none in money-path code',
                              '    ✓  App-zone dates       none outside Community#today',
                              '    ✓  New JS files         none',
                              '    ✓  Bundle budget        first load: 180.7 KB gzipped',
                              '    ✓  gitleaks             no secrets',
                              '    ✓  bundle audit         no vulnerabilities',
                              '    ✓  npm audit            no vulnerabilities',
                              '    ✓  RSpec                4000 examples, 0 failures, seed 4242',
                              '    ✓  Vitest               Test Files  140 passed, Tests  1500 passed',
                              '    ✓  Node scripts         7 tests passed',
                              '    ✓  API fixtures         no drift',
                              '    ✓  Annotations          no drift',
                              '    ✓  Playwright           300 passed',
                              '    ✓  Screen states        100%',
                              '    ✓  Integration          95 passed',
                              '    ✓  iOS Safari           36 screens: 2 failed, 2 of them known',
                              '    ✓  VoiceOver            2 passed',
                              '    ✓  Gem freshness        all current',
                              '    ✓  npm freshness        all current'
                            ])
      expect(plain).to include("  All checks passed.\n")
      expect(plain).to match(/    Completed in 0m \d+s\n\z/)
    end

    it 'runs each tool with the arguments and settings the step names' do
      result
      expect(sandbox.call_lines).to include(
        'ruby -e print RUBY_VERSION', 'curl -sf https://endoflife.date/api/ruby/4.0.json',
        'curl -sf https://endoflife.date/api/nodejs/24.json',
        'bundle exec rubycritic app lib --no-browser --format console --minimum-score 80',
        'bin/tapioca gem --verify', 'bin/tapioca dsl --verify', 'bin/dafny-verify', 'bin/tla-check',
        'bin/bundle-budget', 'gitleaks git . --no-banner --redact', 'bin/visual-coverage', 'bin/test-integration',
        'bin/test-ios', 'bin/test-voiceover'
      )
      debride = sandbox.calls_to('bundle').find { |call| call.args[1] == 'debride' }
      expect(debride.args[2..4]).to eq(['--rails', '--whitelist', debride.args[4]])
      expect(debride.args[5..]).to eq(%w[app lib db/seeds.rb config/initializers config/routes.rb])
      env = sandbox.calls_to('bundle').to_h { |call| [call.args[1..2].join(' '), call.env] }
      expect(env).to include('rails db:migrate:status' => { 'RAILS_ENV' => 'development' },
                             'database_consistency' => { 'RAILS_ENV' => 'test', 'LOG_LEVEL' => 'DEBUG',
                                                         'COLOR' => '0' },
                             'rake test:generate_fixtures' => { 'RAILS_ENV' => 'test' },
                             'annotaterb models' => { 'RAILS_ENV' => 'test' })
      expect(sandbox.call_lines('bundle')).to include(
        'bundle exec brakeman --no-pager -q --ensure-no-obsolete-ignore-entries'
      )
      expect(sandbox.calls_to('npm').find { |call| call.args == %w[run test:e2e] }.env)
        .to eq('E2E_SKIP_BUILD' => '1')
    end

    # The whitelist debride reads is .debride_whitelist plus every action
    # name in `rails routes`, in a temporary file that is removed after.
    it 'gives debride the whitelist and the route action names' do
      sandbox.fake('bundle', sandbox.answers(bundle_answers.merge(
                                               'exec debride *' => "cp \"$5\" #{sandbox.dir}/whitelist-seen"
                                             )))
      sandbox.fake('npm', sandbox.answers(npm_answers))
      sandbox.fake('curl', sandbox.answers(curl_answers))
      sandbox.fake('git', sandbox.answers(git_answers))
      sandbox.run(script)

      expect(File.read(File.join(sandbox.dir, 'whitelist-seen'))).to eq("# why\nperform\nindex\n")
      whitelist = sandbox.calls_to('bundle').find { |call| call.args[1] == 'debride' }.args[4]
      expect(File).not_to exist(whitelist)
    end
  end

  describe 'Ruby and Node versions' do
    it 'fails when the running Ruby is not the one the Gemfile names' do
      sandbox.fake('ruby', 'printf 4.0.6')

      result = run_check

      expect(result.exitstatus).to eq(1)
      expect(summary_line(result.output, 'Ruby version')).to eq('✗  Ruby version         4.0.6 (Gemfile wants 4.0.7)')
      expect(sandbox.call_lines).not_to include('curl -sf https://endoflife.date/api/ruby/4.0.json')
    end

    it 'fails when the running Node is not the one package.json names' do
      sandbox.fake('node', 'echo v24.20.0')

      result = run_check

      expect(result.exitstatus).to eq(1)
      expect(summary_line(result.output, 'Node version'))
        .to eq('✗  Node version         24.20.0 (package.json wants 24.21.0)')
      expect(sandbox.call_lines).not_to include('curl -sf https://endoflife.date/api/nodejs/24.json')
    end

    # fnm reads .node-version to pick the Node for a shell in this folder;
    # CI and Heroku read engines.node. They must name the same version.
    it 'fails when .node-version names another version than package.json' do
      sandbox.write('.node-version', "24.20.0\n")

      result = run_check

      expect(result.exitstatus).to eq(1)
      expect(summary_line(result.output, 'Node version'))
        .to eq('✗  Node version         .node-version says 24.20.0, package.json says 24.21.0')
    end

    it 'fails when there is no .node-version' do
      File.delete(File.join(sandbox.root, '.node-version'))

      result = run_check

      expect(result.exitstatus).to eq(1)
      expect(summary_line(result.output, 'Node version'))
        .to eq('✗  Node version         .node-version says nothing, package.json says 24.21.0')
    end

    it 'accepts a .node-version written with a v, the way fnm also writes it' do
      sandbox.write('.node-version', "v24.21.0\n")

      result = run_check

      expect(result).to be_success, result.output
      expect(summary_line(result.output, 'Node version')).to eq('✓  Node version         24.21.0 (latest)')
    end

    it 'warns when a newer patch release is out' do
      result = run_check(curl: { '*/ruby/4.0.json' => reply('{"latest":"4.0.8"}'),
                                 '*/nodejs/24.json' => reply('{"latest":"24.22.0"}') })

      expect(result).to be_success, result.output
      expect(summary_line(result.output, 'Ruby version')).to eq('⚠  Ruby version         4.0.7 (latest: 4.0.8)')
      expect(summary_line(result.output, 'Node version')).to eq('⚠  Node version         24.21.0 (latest: 24.22.0)')
      expect(result.output).to include('4.0.7 installed — 4.0.8 available', '24.21.0 installed — 24.22.0 available')
      expect(result.output).to include('All checks passed with 2 warning(s).')
    end

    # endoflife.date can take a day or more to list a new release, so the
    # running version can be newer than its "latest".
    it 'passes, and does not offer an older release, when the running version is newer than the list' do
      result = run_check(curl: { '*/ruby/4.0.json' => reply('{"latest":"4.0.6"}'),
                                 '*/nodejs/24.json' => reply('{"latest":"24.9.0"}') })

      expect(result).to be_success, result.output
      expect(summary_line(result.output, 'Ruby version')).to eq('✓  Ruby version         4.0.7 (newer than 4.0.6)')
      expect(summary_line(result.output, 'Node version')).to eq('✓  Node version         24.21.0 (newer than 24.9.0)')
      expect(result.output).not_to include('available')
      expect(result.output).to include('All checks passed.')
    end

    it 'passes without the latest release when the network is down' do
      result = run_check(curl: { '*' => 'exit 6' })

      expect(result).to be_success, result.output
      expect(summary_line(result.output, 'Ruby version')).to eq('✓  Ruby version         4.0.7')
      expect(summary_line(result.output, 'Node version')).to eq('✓  Node version         24.21.0')
      expect(step_output(result.output, 'Node.js version'))
        .to include('Could not check latest patch (network unavailable)')
    end
  end

  describe 'Database migrations' do
    let(:pending) do
      reply("database: comeals_development\n\n up     20261018000000  Old\n  down    20261019000000  New\n")
    end

    it 'fails and lists the migrations that are not run' do
      result = run_check(bundle: { 'exec rails db:migrate:status' => pending })

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'Database migrations'))
        .to include('✗ Pending migrations detected', '      down    20261019000000  New')
      expect(summary_line(result.output, 'Migrations')).to eq('✗  Migrations           pending')
    end

    # A worktree migrates only its own test database.
    it 'checks the test database in a worktree, whose .env sets TEST_DB_SUFFIX' do
      sandbox.write('.env', "VITE_PUSHER_KEY=x\nTEST_DB_SUFFIX=_task\n")

      run_check

      status = sandbox.calls_to('bundle').find { |call| call.args.include?('db:migrate:status') }
      expect(status.env).to eq('RAILS_ENV' => 'test')
    end

    it 'checks the development database when .env has no TEST_DB_SUFFIX' do
      sandbox.write('.env', "VITE_PUSHER_KEY=x\n")

      run_check

      status = sandbox.calls_to('bundle').find { |call| call.args.include?('db:migrate:status') }
      expect(status.env).to eq('RAILS_ENV' => 'development')
    end
  end

  describe 'static analysis that fails' do
    it 'shows what each failing tool found' do
      result = run_check(
        bundle: {
          'exec rubocop --parallel' => reply("app/models/meal.rb:3:5: C: Style/Thing: Use the other thing.\n  " \
                                             "meal.thing\n512 files inspected, 1 offense detected\n", status: 1),
          'exec brakeman --no-pager -q --ensure-no-obsolete-ignore-entries' => reply(
            "Security Warnings: 2\n+------+\n| SQL  |\n+------+\n", status: 3
          ),
          'exec fasterer' => reply("app/models/meal.rb:4 Hash#fetch with second argument is slower\n" \
                                   "120 files inspected, 1 offense detected\n", status: 1),
          'exec debride *' => reply("These methods MIGHT not be called:\n\nMeal\n  old_thing   app/models/meal.rb:9\n"),
          'exec database_consistency' => reply("NullConstraintChecker fail Meal date column is required\n",
                                               status: 1),
          'exec srb tc' => reply("app/models/meal.rb:3: Method `x` does not exist\nErrors: 1\n", status: 1)
        },
        npm: {
          'run lint' => reply("> comeals@2.0.0 lint\n\n/app/a.jsx\n  3:1  error  no-unused-vars\n", status: 1),
          'run typecheck' => reply("src/a.ts(3,1): error TS2322: Type 'x'.\nsrc/b.ts(4,1): error TS2322: y\n",
                                   status: 2),
          'run format:check' => reply("[warn] app/a.jsx\n[warn] Code style issues found. Run Prettier.\n", status: 1)
        }
      )

      expect(result.exitstatus).to eq(1)
      out = result.output
      expect(step_output(out, 'RuboCop'))
        .to eq("==> RuboCop\n    ✗ 512 files inspected, 1 offense detected\n" \
               "app/models/meal.rb:3:5: C: Style/Thing: Use the other thing.\n\n")
      expect(step_output(out, 'Brakeman')).to include('✗ 2 security warning(s)', "+------+\n| SQL  |\n")
      expect(step_output(out, 'Fasterer')).to include('✗ 120 files inspected, 1 offense detected',
                                                      'app/models/meal.rb:4 Hash#fetch')
      expect(step_output(out, 'Debride'))
        .to include('✗ 1 method(s) without a caller', "Meal\n  old_thing   app/models/meal.rb:9\n")
      expect(step_output(out, 'Database consistency')).to include('✗ 1 check(s) where a model and the schema disagree',
                                                                  'NullConstraintChecker fail Meal date')
      expect(step_output(out, 'ESLint')).to include('✗ Issues found', '3:1  error  no-unused-vars')
      expect(step_output(out, 'ESLint')).not_to include('> comeals@2.0.0 lint')
      expect(step_output(out, 'TypeScript')).to include('✗ 2 type error(s)', 'src/b.ts(4,1): error TS2322')
      expect(step_output(out, 'Sorbet')).to include('✗ 1 type error(s)', 'app/models/meal.rb:3: Method')
      expect(step_output(out, 'Prettier')).to include("✗ Formatting issues\n[warn] app/a.jsx\n")
      expect(step_output(out, 'Prettier')).not_to include('Code style issues')
      names = ['RuboCop', 'Brakeman', 'Fasterer', 'Debride', 'Database consistency', 'ESLint', 'TypeScript',
               'Sorbet', 'Prettier']
      expect(names.map { |name| summary_line(out, name) }).to eq([
                                                                   '✗  RuboCop              512 files inspected, ' \
                                                                   '1 offense detected',
                                                                   '✗  Brakeman             2 warnings',
                                                                   '✗  Fasterer             120 files inspected, ' \
                                                                   '1 offense detected',
                                                                   '✗  Debride              1 suspects',
                                                                   '✗  Database consistency 1 disagreements',
                                                                   '✗  ESLint               issues found',
                                                                   '✗  TypeScript           2 type error(s)',
                                                                   '✗  Sorbet               1 type error(s)',
                                                                   '✗  Prettier             formatting issues'
                                                                 ])
      expect(out).to include('9 check(s) failed.')
    end

    it 'fails a tool that stopped before it printed its count' do
      result = run_check(
        bundle: {
          'exec brakeman --no-pager -q --ensure-no-obsolete-ignore-entries' => reply("cannot parse\n", status: 1),
          'exec fasterer' => reply("crashed\n", status: 1),
          'exec database_consistency' => reply("could not connect\n", status: 1),
          'exec srb tc' => reply("sorbet crashed\n", status: 1)
        }
      )

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'Brakeman')).to include('✗ Brakeman failed (exit 1)', 'cannot parse')
      expect(summary_line(result.output, 'Brakeman')).to eq('✗  Brakeman             ? warnings')
      expect(summary_line(result.output, 'Fasterer')).to eq('✗  Fasterer             no summary')
      expect(step_output(result.output, 'Fasterer')).to include('✗ fasterer produced no summary')
      expect(summary_line(result.output, 'Database consistency')).to eq('✗  Database consistency 0 disagreements')
      expect(summary_line(result.output, 'Sorbet')).to eq('✗  Sorbet               ? type error(s)')
    end

    it 'fails ESLint when npm prints a warning and exits 1' do
      warning = "/app/a.jsx\n  12:6  warning  React Hook useEffect has a missing dependency  " \
                "react-hooks/exhaustive-deps\n" \
                "\n✖ 1 problem (0 errors, 1 warning)\n\nESLint found too many warnings (maximum: 0).\n"
      result = run_check('eslint', npm: {
                           'run lint' => reply("> comeals@2.0.0 lint\n> eslint . --max-warnings 0\n#{warning}",
                                               status: 1)
                         })

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'ESLint'))
        .to include('✗ Issues found', '12:6  warning  React Hook useEffect has a missing dependency')
      expect(summary_line(result.output, 'ESLint')).to eq('✗  ESLint               issues found')
    end

    it 'fails Database consistency when the tool prints a warning and exits 0' do
      warning = "Loaded configurations: .database_consistency.yml\n" \
                'LengthConstraintChecker warning Meal name ' \
                "column character limit is greater than the length validator allows\n"
      result = run_check('database_consistency', bundle: { 'exec database_consistency' => reply(warning) })

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'Database consistency'))
        .to include('LengthConstraintChecker warning Meal name ' \
                    'column character limit is greater than the length validator allows')
      expect(summary_line(result.output, 'Database consistency')).to eq('✗  Database consistency 1 warnings')
    end

    it 'passes Database consistency when an ok line has the word warning in a column or model name' do
      ok_line = "NullConstraintChecker ok Meal warning_note column is optional\n"
      result = run_check('database_consistency', bundle: { 'exec database_consistency' => reply(ok_line) })

      expect(result).to be_success, result.output
      expect(summary_line(result.output, 'Database consistency'))
        .to eq('✓  Database consistency models and schema agree')
    end

    it 'prints both fail and warning lines when Database consistency exits 1 with both' do
      both = "NullConstraintChecker fail Meal date column is required\n" \
             "LengthConstraintChecker warning Meal name column character limit is greater\n"
      result = run_check('database_consistency', bundle: { 'exec database_consistency' => reply(both, status: 1) })

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'Database consistency'))
        .to include('NullConstraintChecker fail Meal date column is required',
                    'LengthConstraintChecker warning Meal name column character limit is greater')
      expect(summary_line(result.output, 'Database consistency')).to eq('✗  Database consistency 1 disagreements')
    end

    it 'fails Brakeman when the tool prints obsolete ignore entries and exits 0' do
      obsolete = "== Overview ==\n\nErrors: 0\nSecurity Warnings: 0\n\n== Obsolete Ignore Entries ==\n\n" \
                 "0000000000000000000000000000000000000000000000000000000000000000\n\nNo warnings found\n"
      result = run_check('brakeman', bundle: {
                           'exec brakeman --no-pager -q --ensure-no-obsolete-ignore-entries' => reply(obsolete)
                         })

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'Brakeman'))
        .to include('== Obsolete Ignore Entries ==',
                    '0000000000000000000000000000000000000000000000000000000000000000')
      expect(summary_line(result.output, 'Brakeman')).to eq('✗  Brakeman             obsolete ignore entries')
    end

    it 'fails Brakeman when obsolete ignore entries exit 9 and prints the fingerprints' do
      obsolete = "== Overview ==\n\nErrors: 0\nSecurity Warnings: 0\n\n== Obsolete Ignore Entries ==\n\n" \
                 "0000000000000000000000000000000000000000000000000000000000000000\n\nNo warnings found\n\n" \
                 "[Error] Obsolete ignore entries were found, exiting with an error code.\n"
      result = run_check('brakeman', bundle: {
                           'exec brakeman --no-pager -q --ensure-no-obsolete-ignore-entries' => reply(obsolete,
                                                                                                      status: 9)
                         })

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'Brakeman'))
        .to include('✗ Obsolete ignore entries found', '== Obsolete Ignore Entries ==',
                    '0000000000000000000000000000000000000000000000000000000000000000')
      expect(summary_line(result.output, 'Brakeman')).to eq('✗  Brakeman             obsolete ignore entries')
    end

    it 'names the security warnings and prints both sections when Brakeman finds warnings and obsolete entries' do
      both = "== Overview ==\n\nErrors: 0\nSecurity Warnings: 2\n\n== Obsolete Ignore Entries ==\n\n" \
             "0000000000000000000000000000000000000000000000000000000000000000\n\n== Warnings ==\n\n" \
             "Confidence: High\nCategory: SQL Injection\n"
      result = run_check('brakeman', bundle: {
                           'exec brakeman --no-pager -q --ensure-no-obsolete-ignore-entries' => reply(both, status: 3)
                         })

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'Brakeman'))
        .to include('✗ 2 security warning(s)', '== Obsolete Ignore Entries ==',
                    '0000000000000000000000000000000000000000000000000000000000000000',
                    '== Warnings ==', 'Category: SQL Injection')
      expect(summary_line(result.output, 'Brakeman')).to eq('✗  Brakeman             2 warnings')
    end

    it 'names the errors when Brakeman reports a parse error and exits 7' do
      parse_error = "== Overview ==\n\nErrors: 1\nSecurity Warnings: 0\n\n== Errors ==\n\n" \
                    "Error: Could not parse app/models/meal.rb\nLocation: app/models/meal.rb:12\n\nNo warnings found\n"
      result = run_check('brakeman', bundle: {
                           'exec brakeman --no-pager -q --ensure-no-obsolete-ignore-entries' => reply(parse_error,
                                                                                                      status: 7)
                         })

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'Brakeman'))
        .to include('✗ 1 error(s) while scanning', '== Errors ==', 'Error: Could not parse app/models/meal.rb')
      expect(summary_line(result.output, 'Brakeman')).to eq('✗  Brakeman             1 errors')
    end

    describe 'RubyCritic' do
      it 'fails below the minimum score and names the worst files' do
        result = run_check(bundle: { 'exec rubycritic *' => reply("Meal:\n  Rating: F\nMealLedger:\n  Rating: A\n" \
                                                                  "Score (78.3) is below the minimum 80.0\n",
                                                                  status: 1) })

        expect(step_output(result.output, 'RubyCritic'))
          .to eq("==> RubyCritic\n    ✗ Score: 78.3 — below the minimum of 80\nMeal:\n  Rating: F\n\n")
        expect(summary_line(result.output, 'RubyCritic')).to eq('✗  RubyCritic           Score: 78.3 (minimum: 80)')
      end

      it 'fails when it printed no score' do
        result = run_check(bundle: { 'exec rubycritic *' => reply("undefined method\nfrom flog.rb:3\n", status: 1) })

        expect(step_output(result.output, 'RubyCritic'))
          .to include('✗ rubycritic produced no score (it may have crashed)', "undefined method\nfrom flog.rb:3\n")
        expect(summary_line(result.output, 'RubyCritic')).to eq('✗  RubyCritic           no score produced')
      end
    end

    it 'fails when the RBI files are stale, and lists what tapioca would change' do
      sandbox.fake_script('bin/tapioca', sandbox.answers({ 'dsl --verify' => reply(
        "Checking for out-of-date RBIs...\n  create  sorbet/rbi/dsl/meal.rbi\nRBI files are out-of-date\n", status: 1
      ) }))

      result = run_check

      expect(step_output(result.output, 'RBI files'))
        .to include('✗ RBI files are out of date', "  create  sorbet/rbi/dsl/meal.rbi\n")
      expect(summary_line(result.output, 'RBI files'))
        .to eq('✗  RBI files            stale — run bin/tapioca gem && bin/tapioca dsl')
    end

    it 'does not run the dsl check when the gem check fails' do
      sandbox.fake_script('bin/tapioca', 'exit 1')

      result = run_check

      expect(sandbox.call_lines.grep(/tapioca/)).to eq(['bin/tapioca gem --verify'])
      expect(summary_line(result.output, 'RBI files')).to start_with('✗')
    end

    it 'fails when a proof fails, and shows the end of what Dafny said' do
      sandbox.fake_script('bin/dafny-verify', <<~BASH)
        echo 'proofs/Sums.dfy(3,4): Error: a postcondition could not be proved'
        echo 'Dafny program verifier finished with 3 verified, 1 error'
        exit 1
      BASH

      result = run_check

      expect(step_output(result.output, 'Dafny proofs'))
        .to eq("==> Dafny proofs\n    ✗ Not every proof passed\n" \
               "proofs/Sums.dfy(3,4): Error: a postcondition could not be proved\n" \
               "Dafny program verifier finished with 3 verified, 1 error\n\n")
      expect(summary_line(result.output, 'Dafny proofs')).to eq('✗  Dafny proofs         3 verified, 1 error')
    end

    it 'fails when Dafny did not run at all' do
      sandbox.fake_script('bin/dafny-verify',
                          "echo 'bin/dafny-verify: no Dafny zip is pinned for this machine.'; exit 1")

      result = run_check

      expect(summary_line(result.output, 'Dafny proofs')).to eq('✗  Dafny proofs         did not run')
    end

    it 'fails when a model case does not give the result it expects, and shows what bin/tla-check said' do
      sandbox.fake_script('bin/tla-check', <<~BASH)
        echo 'FAIL  Settle.no-trigger (1 s): expected SettledRowsStay to fail, but: TLC exited with 1'
        exit 1
      BASH

      result = run_check

      expect(step_output(result.output, 'TLA+ models'))
        .to eq("==> TLA+ models\n    ✗ Not every case gave the result it expects\n" \
               "FAIL  Settle.no-trigger (1 s): expected SettledRowsStay to fail, but: TLC exited with 1\n\n")
      expect(summary_line(result.output, 'TLA+ models')).to eq('✗  TLA+ models          see bin/tla-check')
    end
  end

  describe 'the checks that read the code' do
    it 'fails on a TODO marker in money-path code, and on a date read from the app zone' do
      sandbox.write('app/services/settlement.rb', "# TODO: round later\nx = Date.today\n")

      result = run_check

      expect(step_output(result.output, 'TODO markers'))
        .to include('✗ Markers found in money-path code', 'app/services/settlement.rb:1:# TODO: round later')
      expect(step_output(result.output, 'App-zone dates'))
        .to include('✗ Date read from the app zone (use Community#today)',
                    'app/services/settlement.rb:2:x = Date.today')
      expect(summary_line(result.output, 'TODO markers')).to eq('✗  TODO markers         markers in money-path code')
      expect(summary_line(result.output, 'App-zone dates')).to eq('✗  App-zone dates       app-zone date reads')
    end

    it 'does not count a word that only contains TODO' do
      sandbox.write('app/models/todo_list.rb', "TODOS = 1\n")

      expect(summary_line(run_check.output, 'TODO markers')).to start_with('✓')
    end

    it 'fails on a .jsx file that is not on the list, and on a listed file that is gone' do
      sandbox.write('app/frontend/src/brand_new.jsx')
      sandbox.write('docs/agents/frontend-js-files.txt', "# the list\napp/frontend/src/converted.js\n" \
                                                         "app/frontend/src/old.jsx\n")

      result = run_check

      expect(step_output(result.output, 'New JS files'))
        .to include("✗ New .js/.jsx file(s): write new frontend code in TypeScript (ADR 0001)\n" \
                    "app/frontend/src/brand_new.jsx\n",
                    "✗ Converted file(s) still listed in docs/agents/frontend-js-files.txt; remove them\n" \
                    "app/frontend/src/converted.js\n")
      expect(summary_line(result.output, 'New JS files')).to eq('✗  New JS files         list out of date')
    end

    it 'fails on a listed file that is gone, alone' do
      sandbox.write('docs/agents/frontend-js-files.txt', "app/frontend/src/converted.js\napp/frontend/src/old.jsx\n")

      out = step_output(run_check.output, 'New JS files')

      expect(out).to include('✗ Converted file(s) still listed')
      expect(out).not_to include('New .js/.jsx file(s)')
    end
  end

  describe 'Bundle budget' do
    it 'fails over budget and shows both numbers' do
      sandbox.fake_script('bin/bundle-budget', "echo 'ok     first load: 180.7 KB gzipped (budget 190 KB)'; " \
                                               "echo 'OVER   total     : 300.1 KB gzipped (budget 295 KB)'; exit 1")

      result = run_check

      expect(step_output(result.output, 'Bundle budget'))
        .to eq("==> Bundle budget\n    ✗ Over budget\n      " \
               "ok     first load: 180.7 KB gzipped (budget 190 KB)\n      " \
               "OVER   total     : 300.1 KB gzipped (budget 295 KB)\n\n")
      expect(summary_line(result.output, 'Bundle budget')).to eq('✗  Bundle budget        over budget')
    end

    it 'fails without measuring and shows stdout when the build fails with no stderr' do
      result = run_check(npm: { 'run build' => reply("error during build\n", status: 1) })

      expect(sandbox.call_lines).not_to include('bin/bundle-budget')
      expect(step_output(result.output, 'Bundle budget')).to include('✗ Build failed', 'error during build')
      expect(summary_line(result.output, 'Bundle budget')).to eq('✗  Bundle budget        build failed')
    end

    it 'fails without measuring and shows stderr when the build prints an error to stderr' do
      failed_build = "#{sandbox.says("Build failed with 1 error:\nsrc/index.jsx:9:1\n")} >&2; exit 1"
      result = run_check('bundle_budget', npm: { 'run build' => failed_build })

      expect(result.exitstatus).to eq(1)
      expect(sandbox.call_lines).not_to include('bin/bundle-budget')
      expect(step_output(result.output, 'Bundle budget'))
        .to include('✗ Build failed', 'Build failed with 1 error:', 'src/index.jsx:9:1')
      expect(summary_line(result.output, 'Bundle budget')).to eq('✗  Bundle budget        build failed')
    end

    it 'is how the CI bundle-budget job runs the build and budget check' do
      ci = YAML.safe_load_file(Rails.root.join('.github/workflows/ci.yml').to_s)
      runs = ci['jobs']['bundle-budget']['steps'].filter_map { it['run'] }

      expect(runs).to eq(['npm ci', 'bin/check bundle_budget'])
    end

    it 'says unknown when the passing output has no first-load line' do
      sandbox.fake_script('bin/bundle-budget')

      expect(summary_line(run_check.output, 'Bundle budget')).to eq('✓  Bundle budget        unknown gzipped')
    end

    it 'fails when the build prints a Vite or Rolldown warning to stderr and exits 0' do
      warning = "[plugin builtin:vite-reporter] \n" \
                "(!) Some chunks are larger than 700 kB after minification. Consider:\n"
      build_with_warning = "#{sandbox.says("built in 3.2s\n")}; #{sandbox.says(warning)} >&2; exit 0"
      result = run_check('bundle_budget', npm: { 'run build' => build_with_warning })

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'Bundle budget'))
        .to include('✗ Build warnings', 'Some chunks are larger than 700 kB after minification.')
      expect(summary_line(result.output, 'Bundle budget')).to eq('✗  Bundle budget        build warnings')
    end

    it 'passes when a working build writes only blank lines to stderr' do
      blank_stderr = "#{sandbox.says("built in 3.2s\n")}; #{sandbox.says("\n   \n")} >&2; exit 0"
      result = run_check('bundle_budget', npm: { 'run build' => blank_stderr })

      expect(result).to be_success, result.output
      expect(summary_line(result.output, 'Bundle budget')).to eq('✓  Bundle budget        first load: 180.7 KB gzipped')
    end
  end

  describe 'security' do
    it 'fails when gitleaks is not installed' do
      File.delete(File.join(sandbox.fakebin, 'gitleaks'))

      result = run_check

      expect(step_output(result.output, 'gitleaks')).to include('✗ gitleaks is not installed (bin/setup installs it')
      expect(summary_line(result.output, 'gitleaks')).to eq('✗  gitleaks             not installed')
    end

    it 'fails when gitleaks finds a secret, and shows the finding without the value' do
      sandbox.fake('gitleaks', "#{sandbox.says("Finding: KEY=REDACTED\nSecret: REDACTED\nRuleID: generic\n" \
                                               "File: config/x.rb\nLine: 3\nCommit: abc123\nEntropy: 4.1\n")}; exit 1")

      result = run_check

      expect(step_output(result.output, 'gitleaks'))
        .to eq("==> gitleaks\n    ✗ Secrets found\nFinding: KEY=REDACTED\nSecret: REDACTED\nRuleID: generic\n" \
               "File: config/x.rb\nLine: 3\nCommit: abc123\n\n")
      expect(summary_line(result.output, 'gitleaks')).to eq('✗  gitleaks             secrets found')
    end

    it 'warns, and does not fail, when only the advisory update failed' do
      result = run_check(bundle: { 'exec bundle audit update' => reply(
        "Updating ruby-advisory-db ...\nfatal: unable to access 'https://github.com/rubysec/ruby-advisory-db/'\n" \
        "failed to update\n", status: 1
      ) })

      expect(result).to be_success, result.output
      expect(step_output(result.output, 'bundle audit'))
        .to include('⚠ Advisory database update failed; gems checked against the cached copy', 'failed to update')
      expect(summary_line(result.output, 'bundle audit'))
        .to eq('⚠  bundle audit         advisory db update failed, cached copy clean')
    end

    # Two bin/check runs in two worktrees once updated the shared copy at
    # the same moment, and git left it broken (#254). The update now runs
    # under a lock on a file beside the copy, and the check itself never
    # updates.
    it 'updates the advisory database under a lock, then checks without updating' do
      lock_held = File.join(sandbox.dir, 'lock-held')
      lock_file = File.join(sandbox.dir, 'home', '.local', 'share', 'ruby-advisory-db.lock')
      # The fake update tries to take the lock itself, without waiting.
      take_lock = 'import fcntl, sys; fcntl.flock(open(sys.argv[1], "a"), fcntl.LOCK_EX | fcntl.LOCK_NB)'
      update = "python3 -c #{take_lock.shellescape} #{lock_file.shellescape} 2>/dev/null || " \
               "touch #{lock_held.shellescape}; exit 0"

      result = run_check('bundle_audit', bundle: { 'exec bundle audit update' => update })

      expect(result).to be_success, result.output
      expect(sandbox.call_lines('bundle')).to eq(['bundle exec bundle audit update', 'bundle exec bundle audit check'])
      expect(File).to exist(lock_held)
    end

    # The update stopped before the check, so no gem was checked (#254).
    it 'says bundle audit could not run when the check names no advisory' do
      result = run_check(bundle: { 'exec bundle audit check' => reply(
        "fatal: Cannot rebase onto multiple branches.\nfailed to update\n", status: 1
      ) })

      expect(result).not_to be_success
      expect(step_output(result.output, 'bundle audit'))
        .to eq("==> bundle audit\n    ✗ bundle audit could not run, so no gem was checked\n" \
               "fatal: Cannot rebase onto multiple branches.\nfailed to update\n\n")
      expect(summary_line(result.output, 'bundle audit')).to eq('✗  bundle audit         could not run')
    end

    it 'fails on a vulnerable gem or package' do
      sandbox.fake_script('bin/npm-audit', "echo 'GHSA-aaaa-aaaa-aaaa  axios: Severity: high'; exit 1")
      result = run_check(
        bundle: { 'exec bundle audit check' => reply("\nName: rack\nVulnerabilities found!\n", status: 1) }
      )

      expect(step_output(result.output, 'bundle audit'))
        .to eq("==> bundle audit\n    ✗ Vulnerable gems found\nName: rack\nVulnerabilities found!\n\n")
      expect(step_output(result.output, 'npm audit')).to include('✗ Vulnerable packages found', 'Severity: high')
      expect(summary_line(result.output, 'bundle audit')).to eq('✗  bundle audit         vulnerabilities found')
      expect(summary_line(result.output, 'npm audit')).to eq('✗  npm audit            vulnerabilities found')
    end

    # The same mistake as #254: a check that never ran must not say it found
    # something, and must not pass.
    it 'says npm audit could not run when bin/npm-audit could not read an answer' do
      sandbox.fake_script('bin/npm-audit', "echo 'npm audit could not run, so no package was checked.'; exit 2")

      result = run_check

      expect(result.exitstatus).to eq(1)
      expect(step_output(result.output, 'npm audit'))
        .to eq("==> npm audit\n    ✗ npm audit could not run, so no package was checked\n" \
               "npm audit could not run, so no package was checked.\n\n")
      expect(summary_line(result.output, 'npm audit')).to eq('✗  npm audit            could not run')
    end

    it 'says which advisories the list allowed when it passes' do
      sandbox.fake_script('bin/npm-audit', "echo 'no new vulnerabilities, 1 allowed: GHSA-aaaa-aaaa-aaaa'")

      result = run_check

      expect(result).to be_success, result.output
      expect(summary_line(result.output, 'npm audit'))
        .to eq('✓  npm audit            no new vulnerabilities, 1 allowed: GHSA-aaaa-aaaa-aaaa')
    end
  end

  describe 'RSpec' do
    it 'fails with the failures and the seed to run them again' do
      result = run_check(bundle: { 'exec rspec' => reply(
        "Randomized with seed 77\n..F\n\nFailures:\n\n  1) Meal works\n     expected 1\n\n" \
        "Finished in 3 seconds\n4000 examples, 1 failure\n\nRandomized with seed 77\n", status: 1
      ) })

      out = step_output(result.output, 'RSpec')
      expect(out).to include('✗ 4000 examples, 1 failure',
                             'Randomized with seed 77. Run the same order again: bundle exec rspec --seed 77',
                             "Failures:\n\n  1) Meal works\n     expected 1\n\nFinished in 3 seconds\n")
      expect(summary_line(result.output, 'RSpec')).to eq('✗  RSpec                4000 examples, 1 failure, seed 77')
    end

    it 'shows the last lines when it failed with no failing example, such as coverage below 100%' do
      result = run_check(bundle: { 'exec rspec' => reply(
        "Randomized with seed 9\n....\n4000 examples, 0 failures\nLine coverage (99.9%) is below the expected " \
        "minimum coverage (100.00%).\nSimpleCov failed with exit 2\n", status: 2
      ) })

      out = step_output(result.output, 'RSpec')
      expect(out).to include('Line coverage (99.9%) is below', 'SimpleCov failed with exit 2')
      expect(out).not_to include("\n....\n")
    end

    it 'gives no seed when rspec stopped before running an example' do
      result = run_check(bundle: { 'exec rspec' => reply("An error occurred while loading spec_helper.\n", status: 1) })

      expect(step_output(result.output, 'RSpec')).not_to include('Randomized with seed')
      expect(summary_line(result.output, 'RSpec')).to eq('✗  RSpec')
    end

    it 'passes without a seed when rspec printed none' do
      result = run_check(bundle: { 'exec rspec' => reply("4000 examples, 0 failures\n") })

      expect(summary_line(result.output, 'RSpec')).to eq('✓  RSpec                4000 examples, 0 failures')
    end
  end

  describe 'Vitest' do
    it 'fails with the end of its output' do
      result = run_check(npm: { 'run test:coverage' => reply("FAIL tests/unit/a.test.js\nERROR: Coverage for " \
                                                             "lines (99%) does not meet threshold (100%)\n",
                                                             status: 1) })

      expect(step_output(result.output, 'Vitest')).to include('✗ Failures detected', 'does not meet threshold')
      expect(summary_line(result.output, 'Vitest')).to eq('✗  Vitest               failures')
    end

    it 'says unknown when it printed no counts' do
      result = run_check(npm: { 'run test:coverage' => reply("no tests\n") })

      expect(summary_line(result.output, 'Vitest')).to eq('✓  Vitest               unknown')
    end
  end

  describe 'Node scripts' do
    it 'fails on a failed test or coverage below 100%, and shows which' do
      result = run_check(npm: { 'run test:bin' => reply("✖ stops when there is no build\nℹ pass 6\n" \
                                                        'ℹ Error: 90.00% line coverage does not meet threshold ' \
                                                        "of 100%.\n", status: 1) })

      expect(step_output(result.output, 'Node scripts'))
        .to eq("==> Node scripts\n    ✗ Failures, or a bin script below 100% coverage\n" \
               "✖ stops when there is no build\nℹ Error: 90.00% line coverage does not meet threshold of 100%.\n\n")
      expect(summary_line(result.output, 'Node scripts')).to eq('✗  Node scripts         failures or coverage')
    end

    it 'says ? when the run printed no count' do
      result = run_check(npm: { 'run test:bin' => reply('') })

      expect(summary_line(result.output, 'Node scripts')).to eq('✓  Node scripts         ? tests passed')
    end
  end

  describe 'API fixtures and annotations' do
    it 'fails when the fixtures could not be made, or the annotations could not be written' do
      result = run_check(bundle: { 'exec rake test:generate_fixtures' => reply("PG::ConnectionBad\n", status: 1),
                                   'exec annotaterb models' => reply("annotaterb: no database\n", status: 1) })

      expect(step_output(result.output, 'API fixtures'))
        .to include('✗ rake test:generate_fixtures failed', 'PG::ConnectionBad')
      expect(step_output(result.output, 'Annotations')).to include('✗ annotaterb failed', 'annotaterb: no database')
      expect(summary_line(result.output, 'API fixtures')).to eq('✗  API fixtures         generation failed')
      expect(summary_line(result.output, 'Annotations')).to eq('✗  Annotations          annotaterb failed')
      expect(sandbox.calls_to('git')).to be_empty
    end

    it 'fails when the made fixtures differ from the committed ones, or annotaterb changed a file' do
      result = run_check(
        git: { 'status --porcelain -- tests/fixtures/' => reply(" M tests/fixtures/meal.json\n") },
        bundle: { 'exec annotaterb models' => reply("Annotated (1): app/models/meal.rb\n") }
      )

      expect(step_output(result.output, 'API fixtures'))
        .to eq("==> API fixtures\n    ✗ Fixtures are stale — commit the regenerated files\n       " \
               "M tests/fixtures/meal.json\n\n")
      expect(step_output(result.output, 'Annotations'))
        .to include('✗ Annotations are stale', 'Annotated (1): app/models/meal.rb')
      expect(summary_line(result.output, 'API fixtures')).to eq('✗  API fixtures         stale fixtures')
      expect(summary_line(result.output, 'Annotations')).to eq('✗  Annotations          stale annotations')
    end
  end

  describe 'the browser suites' do
    let(:failed_run) do
      <<~OUT
        Running 300 tests

          1) [chromium] › tests/e2e/meal.spec.js:10:3 › signs up

            Error: expect(received).toBe(expected)
            Expected: 2

              attachment #1: screenshot (image/png)
              test-results/meal/shot.png

          2) [webkit] › tests/e2e/calendar.spec.js:4:3 › shows the month

            TimeoutError: waiting for locator

          2 failed
          1 flaky
          297 passed (2.1m)
      OUT
    end

    it 'fails a suite with failed tests, and prints each failure up to its attachments' do
      sandbox.fake_script('bin/test-integration', "#{sandbox.says(failed_run)}; exit 1")

      result = run_check(npm: { 'run test:e2e' => reply(failed_run, status: 1) })

      expect(step_output(result.output, 'Playwright')).to eq(<<~OUT)
        ==> Playwright
          1 flaky
          297 passed (2.1m)
            ✗ 2 failed
          1) [chromium] › tests/e2e/meal.spec.js:10:3 › signs up
            Error: expect(received).toBe(expected)
            Expected: 2
          2) [webkit] › tests/e2e/calendar.spec.js:4:3 › shows the month
            TimeoutError: waiting for locator
            Traces and screenshots: test-results/

      OUT
      expect(summary_line(result.output, 'Playwright')).to eq('✗  Playwright           2 failed')
      expect(step_output(result.output, 'Integration tests'))
        .to include('✗ 2 failed', '1) [chromium]', 'Traces and screenshots: test-results/integration/')
      expect(summary_line(result.output, 'Integration')).to eq('✗  Integration          2 failed')
    end

    it 'names a flaky test in a run that passed' do
      result = run_check(npm: { 'run test:e2e' => reply("  1 flaky\n    [webkit] › a.spec.js › b\n  299 passed\n") })

      expect(summary_line(result.output, 'Playwright')).to eq('✓  Playwright           299 passed, 1 flaky')
      expect(step_output(result.output, 'Playwright')).to include("  1 flaky\n    [webkit] › a.spec.js › b\n")
    end

    it 'says failures and unknown when a suite stopped before it counted anything' do
      sandbox.fake_script('bin/test-integration', 'echo "port 21060 is already in use"; exit 1')

      result = run_check(npm: { 'run test:e2e' => reply("Error: no build\n", status: 1) })

      expect(summary_line(result.output, 'Playwright')).to eq('✗  Playwright           failures')
      expect(summary_line(result.output, 'Integration')).to eq('✗  Integration          failures')
    end

    it 'says unknown for a passing suite that printed no count' do
      sandbox.fake_script('bin/test-integration')

      result = run_check(npm: { 'run test:e2e' => reply('') })

      expect(summary_line(result.output, 'Playwright')).to eq('✓  Playwright           unknown')
      expect(summary_line(result.output, 'Integration')).to eq('✓  Integration          unknown')
    end

    it 'says the iOS check did not run on a machine that is not a Mac' do
      sandbox.fake('uname', 'echo Linux')

      result = run_check

      expect(result).to be_success, result.output
      expect(step_output(result.output, 'iOS Safari')).to include('Not run: the iOS simulators need macOS')
      expect(summary_line(result.output, 'iOS Safari')).to eq('ℹ  iOS Safari           not run: needs macOS')
      expect(sandbox.call_lines).not_to include('bin/test-ios')
    end

    it 'fails the iOS check and lists its failed screens, not the passing ones' do
      sandbox.fake_script('bin/test-ios', "echo 'Seeding...'; echo '==> Running integration tests...'; " \
                                          "echo '  ✓ iPad mini, text 100%, login'; " \
                                          "echo '  ✗ iPhone 17, text 200%, meal'; " \
                                          "echo '      the page is 711 wide on a 402 screen'; exit 1")

      result = run_check

      expect(result).not_to be_success
      output = step_output(result.output, 'iOS Safari')
      expect(output).to include('✗ bin/test-ios failed', '✗ iPhone 17, text 200%, meal',
                                'the page is 711 wide on a 402 screen')
      expect(output).not_to include('iPad mini, text 100%, login', 'Seeding')
      expect(summary_line(result.output, 'iOS Safari')).to eq('✗  iOS Safari           see the list above')
    end

    it 'says unknown for an iOS check that passed and printed no count' do
      sandbox.fake_script('bin/test-ios')

      result = run_check

      expect(summary_line(result.output, 'iOS Safari')).to eq('✓  iOS Safari           unknown')
    end

    it 'says the VoiceOver check did not run on a machine that is not a Mac' do
      sandbox.fake('uname', 'echo Linux')

      result = run_check

      expect(result).to be_success, result.output
      expect(step_output(result.output, 'VoiceOver')).to include('Not run: VoiceOver needs macOS')
      expect(summary_line(result.output, 'VoiceOver')).to eq('ℹ  VoiceOver            not run: needs macOS')
      expect(sandbox.call_lines).not_to include('bin/test-voiceover')
    end

    # VoiceOver presses keys in the window in front, so it must not run
    # while someone is using the Mac. It fails rather than passing unrun.
    it 'fails the VoiceOver check without running it when the Mac was used in the last two minutes' do
      sandbox.fake('ioreg', "echo '    | |   \"HIDIdleTime\" = 45000000000'")

      result = run_check

      expect(result).not_to be_success
      expect(step_output(result.output, 'VoiceOver'))
        .to include('Not run: the keyboard or mouse was used 45 seconds ago', 'bin/check voiceover')
      expect(summary_line(result.output, 'VoiceOver'))
        .to eq('✗  VoiceOver            the Mac was in use: run bin/check voiceover')
      expect(sandbox.call_lines).not_to include('bin/test-voiceover')
    end

    it 'fails the VoiceOver check when it cannot read how long the Mac has been idle' do
      sandbox.fake('ioreg', 'exit 1')

      result = run_check

      expect(result).not_to be_success
      expect(summary_line(result.output, 'VoiceOver')).to eq('✗  VoiceOver            could not read the idle time')
      expect(sandbox.call_lines).not_to include('bin/test-voiceover')
    end

    it 'fails the VoiceOver check and shows what each failing test said' do
      sandbox.fake_script('bin/test-voiceover', "echo '  1) tests/voiceover/meal.spec.js:51:1 › sign someone up'; " \
                                                "echo '    Error: Expected VoiceOver to say selected'; " \
                                                "echo '  1 failed'; exit 1")

      result = run_check

      expect(result).not_to be_success
      expect(step_output(result.output, 'VoiceOver'))
        .to include('✗ bin/test-voiceover failed', 'Error: Expected VoiceOver to say selected')
      expect(summary_line(result.output, 'VoiceOver')).to eq('✗  VoiceOver            see the list above')
    end

    it 'says unknown for a VoiceOver check that passed and printed no count' do
      sandbox.fake_script('bin/test-voiceover')

      expect(summary_line(run_check.output, 'VoiceOver')).to eq('✓  VoiceOver            unknown')
    end

    # A full run built the frontend in its Bundle budget step. A run of
    # the VoiceOver step alone did not, and the last build may be of
    # other code.
    it 'reuses the build of a full run, and builds again for `bin/check voiceover`' do
      run_check
      expect(sandbox.calls_to('bin/test-voiceover').last.env).to eq('SKIP_BUILD' => '1')

      result = run_check('voiceover')

      expect(result).to be_success, result.output
      expect(sandbox.calls_to('bin/test-voiceover').last.env).to eq('SKIP_BUILD' => '')
    end

    it 'fails the screen states below the threshold and shows the unseen branches' do
      sandbox.fake_script('bin/visual-coverage', "echo 'Markup branches : 97.5%'; echo 'unseen: meal.tsx:12'; " \
                                                 "echo 'other line'; exit 1")

      result = run_check

      expect(step_output(result.output, 'Screen states'))
        .to eq("==> Screen states\n    ✗ Below the threshold, or the run failed\nunseen: meal.tsx:12\n\n")
      expect(summary_line(result.output, 'Screen states')).to eq('✗  Screen states        97.5%')
    end
  end

  describe 'dependency freshness' do
    it 'reports outdated gems and packages as information, not a failure' do
      result = run_check(
        bundle: { 'outdated' => reply("Fetching gem metadata\n\nGem  Current  Latest\nrack 3.0 3.1\nrails 8.0 8.1\n",
                                      status: 1) },
        npm: { 'outdated' => reply("Package  Current  Wanted  Latest\naxios  1.14.0  1.14.1  1.14.1\n", status: 1) }
      )

      expect(result).to be_success, result.output
      expect(step_output(result.output, 'Ruby gems (outdated)'))
        .to eq("==> Ruby gems (outdated)\n    ⚠ 2 gem(s) have newer versions available\n      " \
               "rack 3.0 3.1\n      rails 8.0 8.1\n\n")
      expect(step_output(result.output, 'npm packages (outdated)'))
        .to include('⚠ 1 package(s) have newer versions available', '      axios  1.14.0  1.14.1  1.14.1')
      expect(summary_line(result.output, 'Gem freshness')).to eq('ℹ  Gem freshness        2 outdated')
      expect(summary_line(result.output, 'npm freshness')).to eq('ℹ  npm freshness        1 outdated')
      expect(result.output).to include('All checks passed.')
    end
  end

  describe 'the summary' do
    it 'counts the warnings next to the failures' do
      result = run_check(curl: curl_answers.merge('*/ruby/4.0.json' => reply('{"latest":"4.0.8"}')),
                         npm: { 'run lint' => reply("error\n", status: 1) })

      expect(result.exitstatus).to eq(1)
      expect(result.output).to include("  1 check(s) failed.\e[0m\n\e[0;33m  1 warning(s).")
      expect(result.output).to match(/Completed in 0m \d+s\n\z/)
    end
  end

  # grep exits 1 when it finds nothing and 2 when it cannot read a path,
  # even if it found matches in the other paths. If these two steps passed
  # on any exit that is not 0, then once a folder they read was moved or
  # renamed, they would pass whatever the code holds.
  describe 'a grep step when one of the paths it reads is gone' do
    it 'still fails on a TODO marker' do
      FileUtils.remove_entry(File.join(sandbox.root, 'app/controllers/api'))
      sandbox.write('app/services/settlement.rb', "# TODO: round later\n")

      result = run_check

      expect(summary_line(result.output, 'TODO markers')).to eq('✗  TODO markers         grep failed (exit 2)')
      expect(step_output(result.output, 'TODO markers'))
        .to include('grep could not read every path it checks (exit 2)', 'app/services/settlement.rb:1:# TODO')
    end

    it 'still fails on a date read from the app zone' do
      FileUtils.remove_entry(File.join(sandbox.root, 'db/seeds.rb'))
      sandbox.write('app/services/settlement.rb', "x = Date.today\n")

      result = run_check

      expect(summary_line(result.output, 'App-zone dates')).to eq('✗  App-zone dates       grep failed (exit 2)')
    end
  end

  # CI runs the steps that no other CI job runs this way (#225):
  #   bin/check sorbet rbi_fresh debride ...
  describe 'with step names' do
    it 'runs only those steps, in the order given, and sums up only them' do
      result = run_check('sorbet', 'todo_markers', 'debride')

      expect(result).to be_success, result.output
      plain = result.output.gsub(/\e\[[0-9;]*m/, '')
      expect(plain.scan(/^==> (.+)$/).flatten).to eq(['Sorbet', 'TODO markers', 'Debride'])
      summary = plain[plain.index("  Summary\n")..].lines.grep(/\A    [✓✗⚠ℹ] /).map(&:rstrip)
      expect(summary).to eq(['    ✓  Sorbet               no type errors',
                             '    ✓  TODO markers         none in money-path code',
                             '    ✓  Debride              no suspects'])
      expect(sandbox.call_lines('bundle').map { it.split[0..2].join(' ') })
        .to eq(['bundle exec srb', 'bundle exec rails', 'bundle exec debride'])
    end

    it 'fails when one of them fails' do
      result = run_check('sorbet', 'fasterer', bundle: { 'exec srb tc' => reply("Errors: 2\n", status: 1) })

      expect(result.exitstatus).to eq(1)
      expect(summary_line(result.output, 'Sorbet')).to eq('✗  Sorbet               2 type error(s)')
    end

    # A name that is not a step must not pass with nothing checked.
    it 'refuses a name that is not a step, before running any' do
      result = run_check('sorbet', 'srb')

      expect(result.exitstatus).to eq(2)
      expect(result.output).to eq("bin/check: no step named srb. Each name is a check_<name> function in bin/check.\n")
      expect(sandbox.calls).to eq([])
    end
  end
end
