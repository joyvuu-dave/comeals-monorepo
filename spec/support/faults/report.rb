# frozen_string_literal: true

module Faults
  # What a fault run found (challenge 30), beyond the storm's own checks:
  #
  #   - a write whose answer was lost, sent again, where the first send
  #     worked (2xx) and the second was answered with an error: the
  #     phone shows an error for a write that was saved;
  #   - a write sent again that was saved twice: two events or two common
  #     house bookings with the title one request gave them;
  #   - a settle that worked, sent again, and answered with anything but
  #     the first answer: the same key must give the same settlement
  #     (ADR 0015), not a second one and not "nothing to settle".
  #
  # And, as counts only, what the faults were and what they did.
  module Report
    # A path with its ids taken out, so the same route counts as one.
    def self.route(method, path) = "#{method.upcase} #{path.gsub(%r{/\d+(?=/|\z)}, '/:id')}"

    # A sign-up, a take-off or a change of one person's attendance. The
    # page sends each with the attendance version it expects, and a send
    # built on an old version is answered 409 "stale", after which the
    # page loads the meal again (ADR 0012). The storm client sends no
    # version, like a page loaded before that check, so its second send
    # is answered as a new request. That is the answer ADR 0012 chose.
    ATTENDANCE = %r{\A(?:POST|PATCH|DELETE) /api/v1/meals/:id/residents/:id\z}

    CAP_PATH = %r{\A/api/v1/meals/(\d+)/max\z}
    MEAL_OPEN_FOR_CAP = 'Meal is open. A cap can only be set on a closed meal.'

    # The exact 409 messages that mean a SERIALIZABLE conflict or a lock wait
    # stopped this send: nothing was saved by this send, try again (#320).
    # A stale 409 has "type": "stale" and a different message, so it never matches.
    CONFLICT_MESSAGES = [
      'Someone else was changing this meal at the same time. Nothing was saved. Try again.',
      'Someone else was changing the calendar at the same time. Nothing was saved. Try again.',
      'Someone else was changing these meals at the same time. Nothing was saved. Try again.',
      'Someone else was changing this at the same time. Nothing was saved. Try again.'
    ].freeze

    # Exceptions that are not errors for a saved write:
    # - A 503 from DatabaseUnreachable: the server could not reach PostgreSQL.
    # - A conflict 409: another transaction ran at the same time, nothing was
    #   saved by this send, and the client can try again (#320).
    # - Attendance routes (ADR 0012).
    # - A cap 400 "Meal is open" when the suite's own record shows another
    #   client sent a reopen of that meal that was saved or may have been
    #   saved between the two sends, with no saved close after that reopen
    #   and before the judged send (#343).
    def self.error_for_a_saved_write(resends, writes: [])
      resends.select { ok?(it.first_status) && !ok?(it.second_status) }
             .reject { expected_refusal?(it, writes) }
             .group_by { [route(it.verb, it.path), it.first_status, it.second_status] }
             .map do |(route, first, second), list|
        "#{route}: answered #{second} when sent again after #{first} (#{list.size}x): #{list.first.second_body[0, 160]}"
      end
    end

    def self.expected_refusal?(resend, writes)
      unreachable?(resend) ||
        conflict_answer?(resend.second_status, resend.second_body) ||
        route(resend.verb, resend.path).match?(ATTENDANCE) ||
        cap_refused_after_reopen?(resend, writes)
    end

    def self.conflict_answer?(status, body)
      return false unless status == 409

      parsed = parsed_json(body)
      parsed['type'].nil? && CONFLICT_MESSAGES.include?(parsed['message'])
    end

    # Only a reopen (PATCH /api/v1/meals/:id/closed with closed: false) can
    # change a closed meal to open in the app and the storm. A reopen that was
    # saved (2xx) or may have been saved (5xx or raised error) counts if its
    # interval overlaps [first_started, second_finished] (nil finished has no
    # upper limit), unless a saved close (2xx) ran wholly after that reopen
    # and wholly before second_started.
    def self.cap_refused_after_reopen?(resend, writes)
      meal_id = cap_refusal_meal_id(resend)
      return false unless meal_id

      closed_path = "/api/v1/meals/#{meal_id}/closed"
      writes.any? do |reopen|
        reopen_between?(reopen, closed_path, resend) &&
          writes.none? { |close| closed_after_reopen?(close, reopen, closed_path, resend) }
      end
    end

    def self.cap_refusal_meal_id(resend)
      return nil unless resend.verb == :patch && resend.second_status == 400
      return nil unless parsed_json(resend.second_body)['message'] == MEAL_OPEN_FOR_CAP
      return nil unless resend.client && resend.first_started && resend.second_started && resend.second_finished

      resend.path[CAP_PATH, 1]
    end

    def self.reopen_between?(write, closed_path, resend)
      write.verb == :patch &&
        write.path == closed_path &&
        parsed_json(write.body)['closed'] == false &&
        !write.client.nil? &&
        write.client != resend.client &&
        (write.finished.nil? || write.finished >= resend.first_started) &&
        write.started <= resend.second_finished
    end

    def self.closed_after_reopen?(close, reopen, closed_path, resend)
      return false if reopen.finished.nil?

      close.verb == :patch &&
        close.path == closed_path &&
        close.outcome == :saved &&
        parsed_json(close.body)['closed'] == true &&
        close.started > reopen.finished &&
        close.finished < resend.second_started
    end

    def self.parsed_json(text)
      parsed = JSON.parse(text.to_s)
      parsed.is_a?(Hash) ? parsed : {}
    rescue JSON::ParserError
      {}
    end

    def self.saved_twice
      twice = ->(relation) { relation.group(:title).having('count(*) > 1').count }
      twice.call(Event.where('title LIKE ?', 'storm-event-%')).map { |title, n| "event #{title} saved #{n} times" } +
        twice.call(CommonHouseReservation.where('title LIKE ?', 'storm-chr-%'))
             .map { |title, n| "common house booking #{title} saved #{n} times" }
    end

    SETTLE = 'POST /api/v1/reconciliations'

    def self.settle_answered_differently(resends)
      resends.select { route(it.verb, it.path) == SETTLE && ok?(it.first_status) }
             .reject { unreachable?(it) || conflict_answer?(it.second_status, it.second_body) }
             .reject { it.second_status == it.first_status && same_json?(it.first_body, it.second_body) }
             .map do |r|
        "settle sent again: #{r.first_status} #{r.first_body[0, 120]}, then #{r.second_status} #{r.second_body[0, 120]}"
      end
    end

    # The answer to a send again is the stored answer (request_keys), which
    # PostgreSQL keeps as jsonb, and jsonb puts the keys in its own order.
    # A phone reads the keys, not their order.
    def self.same_json?(first, second)
      JSON.parse(first) == JSON.parse(second)
    rescue JSON::ParserError
      first == second
    end

    def self.resend_tally(resends)
      resends.group_by { route(it.verb, it.path) }
             .transform_values { |list| list.map { "#{it.first_status}->#{it.second_status}" }.tally }
    end

    def self.ok?(status) = status.is_a?(Integer) && status.between?(200, 299)

    def self.unreachable?(resend)
      resend.second_status == 503 && resend.second_body.include?('could not reach its database')
    end
  end
end
