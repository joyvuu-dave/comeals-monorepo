# frozen_string_literal: true

require 'rails_helper'

# Part of the fault suite (challenge 30).
RSpec.describe Faults::Report do
  let(:resend) { Faults::LossyTransport::Resend }
  let(:write) { Faults::LossyTransport::Write }
  let(:cap_open_body) { '{"message":"Meal is open. A cap can only be set on a closed meal."}' }
  let(:meal_conflict_body) do
    '{"message":"Someone else was changing this meal at the same time. Nothing was saved. Try again."}'
  end

  it 'names a route without its ids' do
    expect(described_class.route(:delete, '/api/v1/meals/12/residents/3/guests/40'))
      .to eq('DELETE /api/v1/meals/:id/residents/:id/guests/:id')
  end

  it 'finds a write that worked and was answered with an error when sent again' do
    resends = [resend.new(:post, '/api/v1/guest-room-reservations', 200, 400, '{}', '{"message":"taken"}'),
               resend.new(:post, '/api/v1/guest-room-reservations', 200, 400, '{}', '{"message":"taken"}'),
               resend.new(:patch, '/api/v1/meals/1/closed', 200, 200, '{}', '{}'),
               resend.new(:post, '/api/v1/meals/1/residents/2', 400, 400, '{}', '{}'),
               resend.new(:post, '/api/v1/events', 200, 503, '{}', JSON.generate(message: DatabaseUnreachable::MESSAGE)),
               resend.new(:delete, '/api/v1/meals/1/residents/2', 200, 404, '{}', '{}')]

    expect(described_class.error_for_a_saved_write(resends))
      .to eq(['POST /api/v1/guest-room-reservations: answered 400 when sent again after 200 (2x): ' \
              '{"message":"taken"}'])
  end

  describe 'cap 400 "Meal is open" after a saved first send (#343)' do
    let(:cap_resend) do
      resend.new(:patch, '/api/v1/meals/5/max', 200, 400, '{}', cap_open_body, 'c1', 10.0, 18.0, 20.0)
    end
    let(:expected_error) do
      ["PATCH /api/v1/meals/:id/max: answered 400 when sent again after 200 (1x): #{cap_open_body}"]
    end

    it 'does not count the cap 400 when another client saved a reopen of that meal between the two sends' do
      reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 12.0, 15.0)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [reopen])).to eq([])
    end

    it 'does not count the cap 400 when another client reopen overlaps the first or second send boundaries' do
      started_early = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 8.0, 11.0)
      at_first_start = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 8.0, 10.0)
      at_second_finish = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 20.0, 22.0)
      finished_late = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 19.0, 22.0)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [started_early])).to eq([])
      expect(described_class.error_for_a_saved_write([cap_resend], writes: [at_first_start])).to eq([])
      expect(described_class.error_for_a_saved_write([cap_resend], writes: [at_second_finish])).to eq([])
      expect(described_class.error_for_a_saved_write([cap_resend], writes: [finished_late])).to eq([])
    end

    it 'counts the cap 400 when there was no write between the two sends' do
      expect(described_class.error_for_a_saved_write([cap_resend], writes: [])).to eq(expected_error)
    end

    it 'counts the cap 400 when another client reopened a different meal between the two sends' do
      other_meal = write.new(:patch, '/api/v1/meals/6/closed', '{"closed":false}', 'c2', 12.0, 15.0)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [other_meal])).to eq(expected_error)
    end

    it 'counts the cap 400 when another client reopened the meal before the first send or after the second' do
      before_first = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 1.0, 9.0)
      after_second = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 21.0, 25.0)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [before_first])).to eq(expected_error)
      expect(described_class.error_for_a_saved_write([cap_resend], writes: [after_second])).to eq(expected_error)
    end

    it 'counts the cap 400 when a write between cannot open the meal, such as a sign-up or a close' do
      signup = write.new(:post, '/api/v1/meals/5/residents/2', '{"late":false,"vegetarian":false}', 'c2', 12.0, 15.0)
      close = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":true}', 'c2', 12.0, 15.0)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [signup, close])).to eq(expected_error)
    end

    it 'counts the cap 400 when only the same client saved a reopen between the two sends' do
      same_client = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c1', 12.0, 15.0)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [same_client])).to eq(expected_error)
    end

    it 'counts a cap 400 with another message even when another client reopened the meal between' do
      other_body = '{"message":"Max can\'t be less than current number of attendees."}'
      other_cap = resend.new(:patch, '/api/v1/meals/5/max', 200, 400, '{}', other_body, 'c1', 10.0, 18.0, 20.0)
      reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 12.0, 15.0)

      expect(described_class.error_for_a_saved_write([other_cap], writes: [reopen]))
        .to eq(["PATCH /api/v1/meals/:id/max: answered 400 when sent again after 200 (1x): #{other_body}"])
    end

    it 'does not count the cap 400 when another client reopen got 503 between the two sends' do
      reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 12.0, 15.0, :maybe_saved)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [reopen])).to eq([])
    end

    it 'does not count the cap 400 when another client reopen raised after starting before the first send' do
      reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 5.0, nil, :maybe_saved)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [reopen])).to eq([])
    end

    it 'counts the cap 400 when another client reopen was answered 400 or 409' do
      ticks = (11..20).each
      clock = -> { ticks.next.to_f }
      answers = [[400, '{"message":"bad"}'], [409, meal_conflict_body]]
      transport = Faults::LossyTransport.new(->(*_args) { answers.shift }, chance: 0.0, seed: 1, clock: clock)
      transport.call(:patch, '/api/v1/meals/5/closed', { 'Authorization' => 'c2' }, '{"closed":false}', '10.0.0.2')
      transport.call(:patch, '/api/v1/meals/5/closed', { 'Authorization' => 'c2' }, '{"closed":false}', '10.0.0.2')

      expect(described_class.error_for_a_saved_write([cap_resend], writes: transport.writes)).to eq(expected_error)
    end

    it 'counts the cap 400 when a saved close ended after the reopen and before the judged send started' do
      reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 11.0, 12.0, :saved)
      close = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":true}', 'c3', 13.0, 15.0, :saved)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [reopen, close])).to eq(expected_error)
    end

    it 'does not count the cap 400 when a second reopen ran after the saved close before the judged send' do
      reopen1 = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 11.0, 12.0, :saved)
      close = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":true}', 'c3', 13.0, 14.0, :saved)
      reopen2 = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 15.0, 16.0, :saved)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [reopen1, close, reopen2])).to eq([])
    end

    it 'does not count the cap 400 when the close after the reopen only got 503' do
      reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 11.0, 12.0, :saved)
      close = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":true}', 'c3', 13.0, 15.0, :maybe_saved)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [reopen, close])).to eq([])
    end

    it 'does not count the cap 400 when a close does not cancel the reopen' do
      reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 11.0, 12.0, :saved)
      raised_reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 5.0, nil, :maybe_saved)
      saved_close = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":true}', 'c3', 13.0, 15.0, :saved)
      post_close = write.new(:post, '/api/v1/meals/5/closed', '{"closed":true}', 'c3', 13.0, 15.0, :saved)
      other_meal_close = write.new(:patch, '/api/v1/meals/6/closed', '{"closed":true}', 'c3', 13.0, 15.0, :saved)
      second_reopen_by_c1 = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c1', 13.0, 15.0, :saved)
      close_at_reopen_finish = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":true}', 'c3', 12.0, 15.0, :saved)
      close_at_start = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":true}', 'c3', 13.0, 18.0, :saved)
      close_past_start = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":true}', 'c3', 13.0, 19.0, :saved)

      expect(described_class.error_for_a_saved_write([cap_resend], writes: [raised_reopen, saved_close])).to eq([])
      [post_close, other_meal_close, second_reopen_by_c1, close_at_reopen_finish,
       close_at_start, close_past_start].each do |non_cancelling|
        expect(described_class.error_for_a_saved_write([cap_resend], writes: [reopen, non_cancelling])).to eq([])
      end
    end

    it 'counts the cap 400 when the resend or reopen has the wrong verb or missing client or timing' do
      reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 11.0, 12.0, :saved)

      post_cap = resend.new(:post, '/api/v1/meals/5/max', 200, 400, '{}', cap_open_body, 'c1', 10.0, 18.0, 20.0)
      expect(described_class.error_for_a_saved_write([post_cap], writes: [reopen]))
        .to eq(["POST /api/v1/meals/:id/max: answered 400 when sent again after 200 (1x): #{cap_open_body}"])

      incomplete = [
        resend.new(:patch, '/api/v1/meals/5/max', 200, 400, '{}', cap_open_body, nil, 10.0, 18.0, 20.0),
        resend.new(:patch, '/api/v1/meals/5/max', 200, 400, '{}', cap_open_body, 'c1', nil, 18.0, 20.0),
        resend.new(:patch, '/api/v1/meals/5/max', 200, 400, '{}', cap_open_body, 'c1', 10.0, nil, 20.0),
        resend.new(:patch, '/api/v1/meals/5/max', 200, 400, '{}', cap_open_body, 'c1', 10.0, 18.0, nil)
      ]
      incomplete.each do |entry|
        expect(described_class.error_for_a_saved_write([entry], writes: [reopen])).to eq(expected_error)
      end

      post_reopen = write.new(:post, '/api/v1/meals/5/closed', '{"closed":false}', 'c2', 12.0, 15.0)
      anonymous_reopen = write.new(:patch, '/api/v1/meals/5/closed', '{"closed":false}', nil, 12.0, 15.0)
      expect(described_class.error_for_a_saved_write([cap_resend], writes: [post_reopen, anonymous_reopen]))
        .to eq(expected_error)
    end
  end

  describe 'conflict 409 on a second send (#320)' do
    let(:controller_conflict_messages) do
      {
        'app/controllers/api/v1/meals_controller.rb' =>
          'Someone else was changing this meal at the same time. Nothing was saved. Try again.',
        'app/controllers/concerns/keyed_writes.rb' =>
          'Someone else was changing the calendar at the same time. Nothing was saved. Try again.',
        'app/controllers/api/v1/reconciliations_controller.rb' =>
          'Someone else was changing these meals at the same time. Nothing was saved. Try again.',
        'app/controllers/api_controller.rb' =>
          'Someone else was changing this at the same time. Nothing was saved. Try again.'
      }
    end

    it 'keeps CONFLICT_MESSAGES in sync with the four app controller files' do
      expect(described_class::CONFLICT_MESSAGES).to match_array(controller_conflict_messages.values)

      controller_conflict_messages.each do |file, message|
        source = Rails.root.join(file).read.gsub(/'\s*\\\s*\n\s*'/, '')
        expect(source).to include(message),
                          "#{file} does not contain #{message.inspect}; update Faults::Report::CONFLICT_MESSAGES"
      end
    end

    it 'treats all four conflict messages as conflict answers and does not count them' do
      controller_conflict_messages.each_value do |message|
        body = JSON.generate(message: message)
        expect(described_class.conflict_answer?(409, body)).to be(true)

        conflict = resend.new(:patch, '/api/v1/meals/5/closed', 200, 409, '{}', body, 'c1', 10.0, 18.0, 20.0)
        expect(described_class.error_for_a_saved_write([conflict])).to eq([])
      end
    end

    it 'counts a 409 with a conflict message when it also carries a type field' do
      typed_body = JSON.generate(message: controller_conflict_messages.values.first, type: 'stale')
      expect(described_class.conflict_answer?(409, typed_body)).to be(false)

      typed_conflict = resend.new(:patch, '/api/v1/meals/5/closed', 200, 409, '{}', typed_body,
                                  'c1', 10.0, 18.0, 20.0)
      expect(described_class.error_for_a_saved_write([typed_conflict]))
        .to eq(["PATCH /api/v1/meals/:id/closed: answered 409 when sent again after 200 (1x): #{typed_body}"])
    end

    it 'counts non-object JSON and invalid JSON bodies without raising' do
      array_body = '[1, 2]'
      bad_json = 'not json'
      resends = [
        resend.new(:patch, '/api/v1/meals/5/closed', 200, 409, '{}', array_body, 'c1', 10.0, 18.0, 20.0),
        resend.new(:patch, '/api/v1/meals/5/max', 200, 400, '{}', bad_json, 'c1', 10.0, 18.0, 20.0)
      ]

      expect(described_class.error_for_a_saved_write(resends))
        .to eq([
                 "PATCH /api/v1/meals/:id/closed: answered 409 when sent again after 200 (1x): #{array_body}",
                 "PATCH /api/v1/meals/:id/max: answered 400 when sent again after 200 (1x): #{bad_json}"
               ])
    end

    it 'counts a 409 or 400 on the closed route when the message is different' do
      stale_body = '{"message":"Someone else changed this meal.","type":"stale"}'
      other_conflict = '{"message":"Other conflict"}'
      other_bad = '{"message":"Change not permitted. Meal has already been reconciled."}'
      resends = [
        resend.new(:patch, '/api/v1/meals/5/closed', 200, 409, '{}', stale_body, 'c1', 10.0, 18.0, 20.0),
        resend.new(:patch, '/api/v1/meals/5/closed', 200, 409, '{}', other_conflict, 'c1', 10.0, 18.0, 20.0),
        resend.new(:patch, '/api/v1/meals/5/closed', 200, 400, '{}', other_bad, 'c1', 10.0, 18.0, 20.0)
      ]

      expect(described_class.error_for_a_saved_write(resends))
        .to eq([
                 "PATCH /api/v1/meals/:id/closed: answered 409 when sent again after 200 (2x): #{stale_body}",
                 "PATCH /api/v1/meals/:id/closed: answered 400 when sent again after 200 (1x): #{other_bad}"
               ])
    end
  end

  it 'finds a settle sent again that was not answered with the first answer' do
    settle = '/api/v1/reconciliations'
    settle_conflict = '{"message":"Someone else was changing these meals at the same time. ' \
                      'Nothing was saved. Try again."}'
    other_conflict = '{"message":"Other conflict"}'
    resends = [resend.new(:post, settle, 201, 201, '{"id":7,"meal_count":1}', '{"meal_count":1,"id":7}'),
               resend.new(:post, settle, 201, 201, '{"id":7}', '{"id":8}'),
               resend.new(:post, settle, 201, 400, '{"id":9}', '{"message":"nothing"}'),
               resend.new(:post, settle, 201, 503, '{"id":9}', JSON.generate(message: DatabaseUnreachable::MESSAGE)),
               resend.new(:post, settle, 201, 409, '{"id":9}', settle_conflict),
               resend.new(:post, settle, 201, 409, '{"id":9}', other_conflict),
               resend.new(:post, settle, 400, 400, '{}', '{}')]

    expect(described_class.settle_answered_differently(resends))
      .to eq(['settle sent again: 201 {"id":7}, then 201 {"id":8}',
              'settle sent again: 201 {"id":9}, then 400 {"message":"nothing"}',
              "settle sent again: 201 {\"id\":9}, then 409 #{other_conflict}"])
  end

  it 'finds an event saved twice' do
    community = create(:community)
    create_list(:event, 2, title: 'storm-event-1-2', community: community)
    create(:event, title: 'storm-event-1-3', community: community)

    expect(described_class.saved_twice).to eq(['event storm-event-1-2 saved 2 times'])
  end
end
