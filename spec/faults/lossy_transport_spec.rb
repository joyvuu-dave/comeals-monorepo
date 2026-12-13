# frozen_string_literal: true

require 'rails_helper'

# Part of the fault suite (challenge 30).
RSpec.describe Faults::LossyTransport do
  let(:sent) { [] }
  let(:ticks) { (1..100).each }
  let(:clock) { -> { ticks.next.to_f } }
  let(:inner) do
    lambda do |method, path, headers, body, _ip|
      sent << [method, path, headers, body]
      [sent.size == 1 ? 200 : 400, "answer #{sent.size}"]
    end
  end

  it 'loses the answer to a write and sends the same request again' do
    transport = described_class.new(inner, chance: 1.0, seed: 1, clock: clock)
    answer = transport.call(:post, '/api/v1/events', { 'Idempotency-Key' => '"k"' }, '{}', '10.0.0.1')

    expect(sent).to eq([[:post, '/api/v1/events', { 'Idempotency-Key' => '"k"' }, '{}']] * 2)
    expect(answer).to eq([400, 'answer 2'])
    expect(transport.resends)
      .to eq([described_class::Resend.new(:post, '/api/v1/events', 200, 400, 'answer 1', 'answer 2',
                                          '10.0.0.1', 1.0, 3.0, 4.0)])
    # The first send succeeded before its answer was lost, so it is recorded as saved.
    expect(transport.writes)
      .to eq([described_class::Write.new(:post, '/api/v1/events', '{}', '10.0.0.1', 1.0, 2.0)])
  end

  it 'never loses the answer to a read and does not record reads as writes' do
    transport = described_class.new(inner, chance: 1.0, seed: 1, clock: clock)
    transport.call(:get, '/api/v1/version', {}, nil, '10.0.0.1')

    expect(sent.size).to eq(1)
    expect(transport.resends).to be_empty
    expect(transport.writes).to be_empty
  end

  it 'loses nothing at a chance of 0 and records a saved write by its authorization header' do
    transport = described_class.new(inner, chance: 0.0, seed: 1, clock: clock)
    transport.call(:patch, '/api/v1/meals/1/closed', { 'Authorization' => 'Bearer tok-2' }, '{"closed":false}',
                   '10.0.0.2')

    expect(sent.size).to eq(1)
    expect(transport.writes)
      .to eq([described_class::Write.new(:patch, '/api/v1/meals/1/closed', '{"closed":false}', 'Bearer tok-2',
                                         1.0, 2.0)])
  end

  it 'records a saved write whose answer was lost even when the second send failed' do
    answers = [[200, '{"message":"Meal closed value updated."}'], [503, '{"message":"db down"}']]
    flaky = lambda do |method, path, headers, body, _ip|
      sent << [method, path, headers, body]
      answers.shift
    end
    transport = described_class.new(flaky, chance: 1.0, seed: 1, clock: clock)

    answer = transport.call(:patch, '/api/v1/meals/1/closed', { 'Authorization' => 'Bearer tok-2' },
                            '{"closed":false}', '10.0.0.2')

    expect(answer).to eq([503, '{"message":"db down"}'])
    expect(transport.writes).to eq([
                                     described_class::Write.new(:patch, '/api/v1/meals/1/closed', '{"closed":false}',
                                                                'Bearer tok-2', 1.0, 2.0, :saved),
                                     described_class::Write.new(:patch, '/api/v1/meals/1/closed', '{"closed":false}',
                                                                'Bearer tok-2', 3.0, 4.0, :maybe_saved)
                                   ])
  end

  it 'sends a write once more and records it with the answer the phone already had' do
    transport = described_class.new(inner, chance: 0.0, seed: 1, clock: clock)
    answer = transport.send_again([:post, '/api/v1/reconciliations', {}, '{}', '10.0.0.1'], [201, 'the settlement'])

    expect(sent).to eq([[:post, '/api/v1/reconciliations', {}, '{}']])
    expect(answer).to eq([200, 'answer 1'])
    expect(transport.resends)
      .to eq([described_class::Resend.new(:post, '/api/v1/reconciliations', 201, 200, 'the settlement', 'answer 1',
                                          '10.0.0.1', nil, 1.0, 2.0)])
    expect(transport.writes)
      .to eq([described_class::Write.new(:post, '/api/v1/reconciliations', '{}', '10.0.0.1', 1.0, 2.0, :saved)])
  end

  it 'sends once more when send_again gets a conflict 409 and records that last answer' do
    conflict = '{"message":"Someone else was changing these meals at the same time. Nothing was saved. Try again."}'
    answers = [[409, conflict], [201, '{"id":7,"meal_count":1}']]
    flaky = lambda do |method, path, headers, body, _ip|
      sent << [method, path, headers, body]
      answers.shift
    end
    transport = described_class.new(flaky, chance: 0.0, seed: 1, clock: clock)
    request = [:post, '/api/v1/reconciliations', { 'Idempotency-Key' => '"settle-1"' }, '{}', '10.9.99.1']

    answer = transport.send_again(request, [201, '{"id":7,"meal_count":1}'])

    expect(sent.size).to eq(2)
    expect(answer).to eq([201, '{"id":7,"meal_count":1}'])
    expect(transport.resends.sole)
      .to eq(described_class::Resend.new(:post, '/api/v1/reconciliations', 201, 201,
                                         '{"id":7,"meal_count":1}', '{"id":7,"meal_count":1}',
                                         '10.9.99.1', nil, 3.0, 4.0))
  end

  it 'sends once more when the second send gets a conflict 409 and records that last answer' do
    conflict = '{"message":"Someone else was changing this meal at the same time. Nothing was saved. Try again."}'
    answers = [[200, 'ok 1'], [409, conflict], [200, 'ok 3']]
    flaky = lambda do |method, path, headers, body, _ip|
      sent << [method, path, headers, body]
      answers.shift
    end
    transport = described_class.new(flaky, chance: 1.0, seed: 1, clock: clock)

    answer = transport.call(:patch, '/api/v1/meals/1/closed', {}, '{"closed":true}', '10.0.0.1')

    expect(sent.size).to eq(3)
    expect(answer).to eq([200, 'ok 3'])
    expect(transport.resends.sole.second_status).to eq(200)
    expect(transport.resends.sole.second_body).to eq('ok 3')
    expect(transport.resends.sole.second_started).to eq(5.0)
    expect(transport.resends.sole.second_finished).to eq(6.0)
  end

  it 'does not send a third time on a conflict 409 when the first send was a conflict 409' do
    conflict = '{"message":"Someone else was changing these meals at the same time. Nothing was saved. Try again."}'
    answers = [[409, conflict], [409, conflict], [201, 'should not be sent']]
    flaky = lambda do |method, path, headers, body, _ip|
      sent << [method, path, headers, body]
      answers.shift
    end
    transport = described_class.new(flaky, chance: 1.0, seed: 1, clock: clock)

    answer = transport.call(:post, '/api/v1/reconciliations', {}, '{}', '10.0.0.1')

    expect(sent.size).to eq(2)
    expect(answer).to eq([409, conflict])
    expect(transport.resends.sole.first_status).to eq(409)
    expect(transport.resends.sole.second_status).to eq(409)
  end

  it 'does not send a third time on a conflict 409 when the first send was 503' do
    conflict = '{"message":"Someone else was changing this meal at the same time. Nothing was saved. Try again."}'
    answers = [[503, 'db down'], [409, conflict], [200, 'should not be sent']]
    flaky = lambda do |method, path, headers, body, _ip|
      sent << [method, path, headers, body]
      answers.shift
    end
    transport = described_class.new(flaky, chance: 1.0, seed: 1, clock: clock)

    answer = transport.call(:patch, '/api/v1/meals/1/closed', {}, '{"closed":true}', '10.0.0.1')

    expect(sent.size).to eq(2)
    expect(answer).to eq([409, conflict])
    expect(transport.resends.sole.first_status).to eq(503)
    expect(transport.resends.sole.second_status).to eq(409)
  end

  it 'does not retry send_again on a conflict 409 when the first answer was not 2xx' do
    conflict = '{"message":"Someone else was changing these meals at the same time. Nothing was saved. Try again."}'
    answers = [[409, conflict], [201, 'should not be sent']]
    flaky = lambda do |method, path, headers, body, _ip|
      sent << [method, path, headers, body]
      answers.shift
    end
    transport = described_class.new(flaky, chance: 0.0, seed: 1, clock: clock)
    request = [:post, '/api/v1/reconciliations', { 'Idempotency-Key' => '"settle-1"' }, '{}', '10.9.99.1']

    answer = transport.send_again(request, [503, 'db down'])

    expect(sent.size).to eq(1)
    expect(answer).to eq([409, conflict])
    expect(transport.resends.sole.second_status).to eq(409)
  end

  it 'truncates recorded resend bodies to 300 characters' do
    answers = [[200, 'a' * 350], [400, 'b' * 350]]
    flaky = ->(*_args) { answers.shift }
    transport = described_class.new(flaky, chance: 1.0, seed: 1, clock: clock)

    transport.call(:post, '/api/v1/events', {}, '{}', '10.0.0.1')

    expect(transport.resends.sole.first_body).to eq('a' * 300)
    expect(transport.resends.sole.second_body).to eq('b' * 300)
  end

  it 'does not send a third time when the second send gets a stale 409' do
    stale = '{"message":"Someone else changed the bills.","type":"stale"}'
    answers = [[200, 'ok 1'], [409, stale], [200, 'should not be sent']]
    flaky = lambda do |method, path, headers, body, _ip|
      sent << [method, path, headers, body]
      answers.shift
    end
    transport = described_class.new(flaky, chance: 1.0, seed: 1, clock: clock)

    answer = transport.call(:patch, '/api/v1/meals/1/bills', {}, '{}', '10.0.0.1')

    expect(sent.size).to eq(2)
    expect(answer).to eq([409, stale])
    expect(transport.resends.sole.second_status).to eq(409)
  end

  it 'records writes answered 500 to 599 as maybe saved, and not 499 or 600' do
    answers = [[499, '{"message":"closed"}'], [500, '{"message":"error"}'], [503, '{"message":"db down"}'],
               [599, '{"message":"edge"}'], [600, '{"message":"above"}']]
    flaky = ->(*_args) { answers.shift }
    transport = described_class.new(flaky, chance: 0.0, seed: 1, clock: clock)

    results = Array.new(5) do
      transport.call(:patch, '/api/v1/meals/1/closed', { 'Authorization' => 'Bearer tok-2' },
                     '{"closed":false}', '10.0.0.2')
    end

    expect(results.map(&:first)).to eq([499, 500, 503, 599, 600])
    expect(transport.writes).to contain_exactly(
      have_attributes(verb: :patch, path: '/api/v1/meals/1/closed', body: '{"closed":false}',
                      client: 'Bearer tok-2', started: 3.0, finished: 4.0, outcome: :maybe_saved),
      have_attributes(verb: :patch, path: '/api/v1/meals/1/closed', body: '{"closed":false}',
                      client: 'Bearer tok-2', started: 5.0, finished: 6.0, outcome: :maybe_saved),
      have_attributes(verb: :patch, path: '/api/v1/meals/1/closed', body: '{"closed":false}',
                      client: 'Bearer tok-2', started: 7.0, finished: 8.0, outcome: :maybe_saved)
    )
  end

  it 'records a write that raises an error as maybe saved with nil finish time, and raises the same error' do
    broken = ->(*_args) { raise Errno::ECONNRESET, 'connection reset' }
    transport = described_class.new(broken, chance: 0.0, seed: 1, clock: clock)

    expect do
      transport.call(:patch, '/api/v1/meals/1/closed', { 'Authorization' => 'Bearer tok-2' },
                     '{"closed":false}', '10.0.0.2')
    end.to raise_error(Errno::ECONNRESET, /connection reset/)

    expect(transport.writes).to contain_exactly(
      have_attributes(verb: :patch, path: '/api/v1/meals/1/closed', body: '{"closed":false}',
                      client: 'Bearer tok-2', started: 1.0, finished: nil, outcome: :maybe_saved)
    )
  end

  it 'does not record a 4xx write or a failing read in writes' do
    answers = [[400, '{"message":"bad"}'], [409, '{"message":"conflict"}'], [503, '{"message":"db down"}']]
    flaky = ->(*_args) { answers.shift || raise(Errno::ECONNRESET, 'reset') }
    transport = described_class.new(flaky, chance: 0.0, seed: 1, clock: clock)

    transport.call(:patch, '/api/v1/meals/1/closed', {}, '{"closed":false}', '10.0.0.1')
    transport.call(:patch, '/api/v1/meals/1/closed', {}, '{"closed":false}', '10.0.0.1')
    transport.call(:get, '/api/v1/version', {}, nil, '10.0.0.1')
    expect { transport.call(:get, '/api/v1/version', {}, nil, '10.0.0.1') }.to raise_error(Errno::ECONNRESET)

    expect(transport.writes).to be_empty
  end
end
