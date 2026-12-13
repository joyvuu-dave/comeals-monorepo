# frozen_string_literal: true

module Faults
  # Wraps a storm transport (challenge 30) so that some answers to writes
  # are lost: the server got the request and answered, but the answer
  # never reached the phone. The phone then sends the same request again,
  # with the same headers and body (the same Idempotency-Key, the same
  # version), and the client sees only the answer to that second send.
  #
  # Every write that was saved (2xx) or may have been saved (5xx, or a send
  # that raised an error) is recorded with the client that sent it, its
  # monotonic start and finish times (finish is nil when the send raised),
  # and whether it was saved for sure (:saved) or only may have been
  # (:maybe_saved). A 4xx write is not recorded because it saved nothing.
  # Every lost answer is recorded with the answer the phone never saw and
  # the answer to the second send. When the first send was saved (2xx) and
  # the second send gets a conflict 409 that says nothing was saved, the
  # transport sends once more so the report judges that last answer (#320).
  # Faults::Report reads both lists.
  class LossyTransport
    Write = Data.define(:verb, :path, :body, :client, :started, :finished, :outcome) do
      def initialize(verb:, path:, body:, client:, started:, finished:, outcome: :saved)
        super
      end
    end
    Resend = Data.define(:verb, :path, :first_status, :second_status, :first_body, :second_body,
                         :client, :first_started, :second_started, :second_finished) do
      def initialize(verb:, path:, first_status:, second_status:, first_body:, second_body:,
                     client: nil, first_started: nil, second_started: nil, second_finished: nil)
        super
      end
    end

    WRITES = %i[post patch put delete].freeze

    attr_reader :resends, :writes

    def initialize(transport, chance:, seed:, clock: Storm::MONOTONIC)
      @transport = transport
      @chance = chance
      @clock = clock
      @rng = Random.new(seed)
      @lock = Mutex.new
      @resends = []
      @writes = []
    end

    def call(method, path, headers, body, ip)
      request = [method, path, headers, body, ip]
      client = sender(headers, ip)
      first_started, status, response, = send_once(request, client)
      return [status, response] unless WRITES.include?(method) && lose?

      second = send_with_conflict_retry(request, client, first_status: status)
      record_resend(request, [status, response], second, first_started)
      [second[1], second[2]]
    end

    # Sends a write once more, with the same headers and body, and records
    # it with the answer the phone already had. For a write whose answer
    # was not lost, or whose answer that worked came on the send again.
    # request is [method, path, headers, body, ip], as #call takes them;
    # first is the [status, body] the phone already had. Records nil for
    # first_started because send_again does not know when the first send
    # started.
    def send_again(request, first)
      client = sender(request[2], request[4])
      second = send_with_conflict_retry(request, client, first_status: first[0])
      record_resend(request, first, second, nil)
      [second[1], second[2]]
    end

    private

    def send_with_conflict_retry(request, client, first_status:)
      attempt = send_once(request, client)
      return attempt unless Report.ok?(first_status) && Report.conflict_answer?(attempt[1], attempt[2])

      send_once(request, client)
    end

    def send_once(request, client)
      started = @clock.call
      begin
        status, response = @transport.call(*request)
      rescue StandardError
        record_write(request, client, started, nil, :maybe_saved)
        raise
      end
      finished = @clock.call
      outcome = write_outcome(status)
      record_write(request, client, started, finished, outcome) if outcome
      [started, status, response, finished]
    end

    def write_outcome(status)
      return :saved if Report.ok?(status)
      return :maybe_saved if status.between?(500, 599)

      nil
    end

    def record_write(request, client, started, finished, outcome)
      method, path, _headers, body, = request
      return unless WRITES.include?(method)

      write = Write.new(method, path, body.to_s, client, started, finished, outcome)
      @lock.synchronize { @writes << write }
    end

    def record_resend(request, first, second, first_started)
      method, path, headers, _body, ip = request
      second_started, second_status, second_body, second_finished = second
      resend = Resend.new(method, path, first[0], second_status, first[1].to_s[0, 300], second_body.to_s[0, 300],
                          sender(headers, ip), first_started, second_started, second_finished)
      @lock.synchronize { @resends << resend }
    end

    def sender(headers, ip) = headers['Authorization'] || ip

    def lose? = @lock.synchronize { @rng.rand < @chance }
  end
end
