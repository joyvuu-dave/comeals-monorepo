# typed: strict
# frozen_string_literal: true

# == Schema Information
#
# Table name: meals
#
#  id                :bigint           not null, primary key
#  cancelled_at      :datetime
#  cap               :decimal(12, 8)
#  closed            :boolean          default(FALSE), not null
#  closed_at         :datetime
#  date              :date             not null
#  description       :text             default(""), not null
#  max               :integer
#  created_at        :datetime         not null
#  updated_at        :datetime         not null
#  community_id      :bigint           not null
#  reconciliation_id :bigint
#  rotation_id       :bigint           not null
#
# Indexes
#
#  index_meals_on_date               (date) UNIQUE
#  index_meals_on_reconciliation_id  (reconciliation_id)
#  index_meals_on_rotation_id        (rotation_id)
#
# Foreign Keys
#
#  fk_rails_...  (community_id => communities.id)
#  fk_rails_...  (reconciliation_id => reconciliations.id)
#  fk_rails_...  (rotation_id => rotations.id)
#
class Meal < ApplicationRecord
  extend T::Sig

  include BelongsToTheCommunity

  # Ransack allowlists for ActiveAdmin filtering and sorting
  sig { params(_auth_object: T.untyped).returns(T::Array[String]) }
  def self.ransackable_attributes(_auth_object = nil)
    %w[id cancelled_at cap closed closed_at created_at date description max reconciliation_id rotation_id updated_at]
  end

  # Attributes frozen once the meal is reconciled. Bills and attendance rows
  # carry their own reconciled guards; this protects the meal row itself.
  # cap feeds max_cost, so editing it would rewrite settled charges; date
  # fixes which settlement period the meal belongs to; reconciliation_id is
  # the pointer to the settlement itself (no re-pointing, no un-reconciling);
  # cancelled_at decides whether the settled lines charge anyone.
  # community_id is deliberately absent: Community is a DB-enforced singleton
  # (unique singleton_guard), so there is no other community to move to and
  # belongs_to already rejects nonexistent ids before before_save runs.
  # description, closed, closed_at, max, and rotation_id are left out on
  # purpose, because no settled charge depends on them (#354).
  FROZEN_WHEN_RECONCILED = T.let(%w[cancelled_at cap date reconciliation_id].freeze, T::Array[String])

  # What may change on a cancelled dinner: its description, and
  # cancelled_at itself, which a restore clears (ADR 0011 rule 11).
  # Everything else waits until it is restored.
  CHANGEABLE_WHEN_CANCELLED = T.let(%w[cancelled_at description updated_at].freeze, T::Array[String])

  audited
  has_associated_audits

  scope :unreconciled, -> { where(reconciliation_id: nil) }
  # The meals a settlement with this cutoff sweeps: not yet settled, with at
  # least one bill, on or before the cutoff, from a day that is over, and
  # with every cost entered, unless nobody is charged.
  #
  # A meal where a cook entered a receipt with money on it and nobody with
  # a price ate is held back (receipt_and_nobody_to_charge): settling it
  # would credit the cook $0 and freeze the meal, and the cook's money
  # would be gone for good, with no error. That covers a meal nobody
  # signed up for, which would have settled with no lines until
  # 2026-09-10, and a meal only people who eat free signed up for, which
  # would have settled with every line at $0 until 2026-10-09 (#94). In
  # production no meal nobody signed up for has ever settled with a cost
  # on it; the last settlement is dated 2024-01-01. Two such dinners wait:
  # a potluck with placeholder costs that were not real money (marked No
  # cost by a one-time data fix), and an empty meal with a receipt typed
  # on the wrong day (moved to the dinner it was for by another).
  #
  # A meal where someone is charged and a cook's cost is blank waits
  # (waiting_for_a_cost, ADR 0011 rule 3): the cook has not said what they
  # spent, and settling would lock their cost at $0. Until 2026-10 such a
  # meal settled, and the audit of 2026-10-11 found 25 blank costs on 19
  # past dinners. A meal with nobody to charge does not wait for a cost:
  # no money moves whatever the cook enters, and a cost with money on it
  # would hold the meal back anyway. So a meal with nobody to charge whose
  # cook slots are all $0 or no-cost settles with no effect.
  #
  # A cancelled dinner is swept whatever its bills and sign-ups (ADR 0011
  # rule 11): it charges nobody, so it is never held back and never
  # waits, and it may have no cook at all. A cook cannot have money on it
  # (comeals_protect_settled_meal refuses cancelling one that does).
  #
  # Meals on today's date are never swept, whatever the cutoff — their
  # receipts and attendance are not final (issue #3). A settlement's own
  # cutoff is at least 14 days back (Reconciliation::DAYS_TO_WAIT); this
  # scope does not check that, because the dashboard averages read it with
  # yesterday as the cutoff.
  scope :settleable_by, lambda { |cutoff, today: Community.instance.today|
    ready = a_bill.and(someone_to_charge.or(a_receipt_with_money.not))
                  .and(someone_to_charge.not.or(a_cost_not_entered.not))
    unreconciled.where(date: ..cutoff).where(date: ...today).where(marked_cancelled.or(ready))
  }
  scope :open, -> { where(closed: false) }
  scope :closed_with_bills, -> { where(closed: true).joins(:bills).distinct }
  # Cancelled dinners (ADR 0011 rule 11), and the ones that were not.
  scope :cancelled, -> { where.not(cancelled_at: nil) }
  scope :not_cancelled, -> { where(cancelled_at: nil) }

  # Meals where at least one person ate (meal_resident or guest).
  # A bill on a meal with no attendees has zero financial impact —
  # the cook absorbs the cost and is not reimbursed — which is why a
  # settlement holds such a meal back when the bill has money on it.
  scope :with_attendees, -> { where(anyone_ate) }

  # Held back from a settlement: a receipt with money on it, and nobody to
  # charge, because nobody signed up or everyone who did eats free. The
  # preview lists these (ReconciliationWarnings, bill_with_no_attendees and
  # bill_with_only_free_eaters) so the reconciler can add someone who pays
  # or remove the bill before settling. A correction to a settled meal is
  # refused when it would leave the meal in this scope
  # (MealCorrecting::NobodyToCharge, #172): the next settlement would
  # credit the cook $0 for that money.
  scope :receipt_and_nobody_to_charge, -> { not_cancelled.where(someone_to_charge.not).where(a_receipt_with_money) }

  # Held back from a settlement until every cook has entered a cost or
  # marked No cost: someone is charged, and a cook's cost is blank (ADR
  # 0011 rule 3). The preview lists these (ReconciliationWarnings,
  # cost_not_entered). Never the same meal as receipt_and_nobody_to_charge.
  # A cancelled dinner never waits: it charges nobody.
  scope :waiting_for_a_cost, -> { not_cancelled.where(someone_to_charge).where(a_cost_not_entered) }

  # EXISTS, not JOIN, so a SUM over meals is not multiplied by the rows.
  # Public because a scope's lambda runs on the relation, which cannot
  # reach a private class method.
  sig { returns(Arel::Nodes::Node) }
  def self.anyone_ate
    mr = MealResident.arel_table
    g = Guest.arel_table
    MealResident.where(mr[:meal_id].eq(arel_table[:id])).arel.exists
                .or(Guest.where(g[:meal_id].eq(arel_table[:id])).arel.exists)
  end

  # At least one eater with a price: an attendance row whose multiplier
  # is above 0, or any guest, because a guest always pays as an adult or
  # as a child (Multiplier::GUEST_PRICES, CHECK
  # guests_multiplier_adult_or_child). A meal where everyone who ate eats
  # free has nobody to charge a share of its cost to.
  sig { returns(Arel::Nodes::Node) }
  def self.someone_to_charge
    mr = MealResident.arel_table
    g = Guest.arel_table
    MealResident.where(mr[:meal_id].eq(arel_table[:id])).where(mr[:multiplier].gt(0)).arel.exists
                .or(Guest.where(g[:meal_id].eq(arel_table[:id])).arel.exists)
  end

  # At least one cook slot, whatever its cost.
  sig { returns(Arel::Nodes::Node) }
  def self.a_bill
    bills = Bill.arel_table
    Bill.where(bills[:meal_id].eq(arel_table[:id])).arel.exists
  end

  sig { returns(Arel::Nodes::Node) }
  def self.marked_cancelled
    arel_table[:cancelled_at].not_eq(nil)
  end

  sig { returns(Arel::Nodes::Node) }
  def self.a_receipt_with_money
    bills = Bill.arel_table
    Bill.where(bills[:meal_id].eq(arel_table[:id])).where(no_cost: false).where(bills[:amount].gt(0)).arel.exists
  end

  # A cook whose cost is not entered yet: $0 and not marked no-cost. The
  # meal page reads a bill the same way (cooksMissingCost in
  # data_store.js). A settlement waits for such a meal when someone is
  # charged (waiting_for_a_cost), and the dashboard averages wait for it
  # instead of counting it at $0.
  sig { returns(Arel::Nodes::Node) }
  def self.a_cost_not_entered
    bills = Bill.arel_table
    Bill.where(bills[:meal_id].eq(arel_table[:id])).where(no_cost: false).where(amount: 0).arel.exists
  end

  belongs_to :reconciliation, optional: true
  # Required (#100). The calendar and the rotation emails show each meal
  # in its rotation, and a meal with no rotation once stopped the nightly
  # EnsureRotationsJob. NOT NULL on the column refuses writes that skip
  # the model. The message is in config/locales/en.yml.
  belongs_to :rotation

  # Settlement line items exist only on reconciled meals, which already refuse
  # destroy (the prepended guard below). restrict_with_error is the readable
  # backstop for the same rule, declared before the destroy cascades so the
  # check runs before anything is deleted.
  has_many :meal_charges, dependent: :restrict_with_error
  has_many :settlement_correction_charges, dependent: :restrict_with_error
  # Corrections made after the meal was settled (ADR 0011 rule 6), oldest
  # first. A meal with one is settled, and refuses destroy anyway.
  has_many :meal_corrections, -> { order(:id) }, dependent: :restrict_with_error, inverse_of: :meal

  has_many :bills, inverse_of: :meal, dependent: :destroy
  has_many :cooks, through: :bills, source: :resident, dependent: :destroy
  has_many :meal_residents, inverse_of: :meal, dependent: :destroy
  has_many :guests, inverse_of: :meal, dependent: :destroy
  has_many :hosts, through: :guests, source: :resident, dependent: :destroy
  has_many :attendees, through: :meal_residents, source: :resident, dependent: :destroy

  validates :date, presence: true
  # NOT NULL. Without this a nil (closed left out of PATCH /closed, or
  # sent as "", which Rails reads as nil) reached the database, and the
  # API answered 500 (#139). Now it is refused with a sentence.
  validates :closed, inclusion: { in: [true, false], message: TrueOrFalse::MESSAGE }
  # Checked only when max changes. A closed meal can hold more eaters than
  # its max: the admin attendance page adds a person past the open spots
  # (admin_correction). A write that leaves max alone, like a menu edit, is
  # not about max and is not refused for it (#93). The message has no
  # "Max" of its own: full_messages puts the attribute name in front.
  validates :max,
            numericality: {
              greater_than_or_equal_to: :attendees_count,
              message: "can't be less than current number of attendees."
            },
            allow_nil: true,
            if: :will_save_change_to_max?

  # The uniqueness query cannot run with a day the database cannot
  # store: PostgreSQL refuses the whole statement, and the admin form
  # answered with an error page. The storable_time rule reports that day.
  validates :date, storable_time: true
  validates :date, calendar_window: true
  validates :date, uniqueness: { if: :storable_date? }

  # A cancelled dinner (ADR 0011 rule 11) charges nobody, so a cook's
  # money on it would be credited $0: a dinner with money on a cost cannot
  # be cancelled. While it is cancelled, only its description changes;
  # its sign-ups, guests and costs have their own freeze
  # (CancelledDinnerFreeze). The trigger comeals_protect_settled_meal
  # holds the money rule for a write that skips the model.
  validate :refuse_cancelling_with_money, if: :cancelling?
  validate :refuse_changes_while_cancelled

  # Set by the admin New Meal form and the meal edit form (app/admin/meal.rb),
  # and by nothing else. Never saved, and not a form field.
  sig { returns(T.nilable(T::Boolean)) }
  attr_accessor :from_admin_form

  # The two admin forms refuse a date after the last meal of the calendar,
  # which is the end of the last rotation (#143). EnsureRotationsJob starts
  # each new rotation the day after the last meal. With a meal after the
  # end, it would skip every schedule day between the end and that meal,
  # and nothing would ever put a meal on those days.
  #
  # Only those forms: the job, the seeds and the test seeds make the meals
  # after the end, one rotation at a time. A flag, not a validation
  # context: Rails gives a save's context to the nested guests too, and a
  # guest's own `on: :create` checks would then not run.
  validate :date_not_after_the_last_rotation, if: :from_admin_form

  # Reconciled meals are immutable (accounting principle: no edits to a closed
  # ledger). Settlement inputs are frozen; an unreconciled meal can still be
  # reconciled (reconciliation_id nil -> id happens via update_all anyway).
  # Before validation, so a reopen clears max before the max check reads
  # it: a meal over its max can always be reopened (#93).
  before_validation :conditionally_set_max
  before_save :reject_frozen_changes_if_reconciled
  before_save :conditionally_set_closed_at
  before_create :set_cap
  # Both destroy guards are prepended: the has_many declarations above
  # register their dependent cascades first, so without prepend a destroy
  # attempt deletes the meal's bills before the guard aborts. In a request
  # that partial delete rolls back, but inside an enclosing transaction
  # (console, rake task, test transaction) the swallowed inner rollback
  # never reaches the outer transaction and the bills stay deleted.
  # Reconciled is declared last so it runs first — its message wins for
  # meals that are both reconciled and closed — and cancelled runs before
  # closed for the same reason.
  before_destroy :reject_destroy_if_closed, prepend: true
  before_destroy :reject_destroy_if_cancelled, prepend: true
  before_destroy :reject_destroy_if_reconciled, prepend: true
  # Every write, from any path, tells the clients (LiveUpdate). Bills,
  # attendance and guests note themselves; `touch: true` on their
  # belongs_to does not run these callbacks.
  after_destroy :note_live_update
  after_save :restamp_attendance_for_new_date, if: :saved_change_to_date?
  after_save :note_live_update

  accepts_nested_attributes_for :guests, allow_destroy: true, reject_if: proc { |attributes|
    attributes['resident_id'].blank?
  }

  # A NULL cap means "no cap".
  sig { returns(T::Boolean) }
  def capped?
    cap.present?
  end

  sig { void }
  def set_cap
    self.cap = T.must(community).cap
  end

  sig { void }
  def conditionally_set_max
    self.max = nil if closed == false
  end

  # The end is the latest date in the database. On an edit that is read
  # before the save, so this meal counts at the date it has now: the last
  # meal cannot move later, and it can move to any earlier day. A date
  # that is not changing is never after the end, because it is already in
  # the database. With no meal at all there is no end, and any date is
  # allowed.
  #
  # On :base, not :date: the form lists an error on an attribute with the
  # attribute's name in front ("Date This date is ..."). The sentence is
  # in config/locales/en.yml.
  sig { void }
  def date_not_after_the_last_rotation
    new_date = date
    last_date = T.cast(Meal.maximum(:date), T.nilable(Date))
    return if new_date.nil? || last_date.nil? || new_date <= last_date

    errors.add(:base, :after_the_last_rotation, ends_on: last_date.strftime('%b %-d, %Y'))
  end

  sig { returns(T::Boolean) }
  def storable_date?
    date = self.date
    !date.nil? && StorableTime.date?(date)
  end

  # closed_at is the "extras" boundary (ClosedMealAttendanceFreeze): an
  # attendance row created after it may back out, a row created before
  # it may not. So every closed meal must have one.
  #
  # This also covers a meal created closed. closed_was is false on a new
  # record, not nil: Rails fills a new record's attributes from the
  # column defaults, and closed defaults to false. A reviewer once read
  # closed_was as nil here and reported that Meal.create!(closed: true)
  # left closed_at empty. It does not (spec/models/meal_spec.rb pins it),
  # and the database CHECK meals_closed_at_matches_closed refuses a
  # closed meal without a timestamp from any write path at all.
  sig { void }
  def conditionally_set_closed_at
    self.closed_at = Time.current if closed == true && closed_was == false
    self.closed_at = nil if closed == false && closed_was == true
  end

  # This meal's page and its calendar month are stale. So are the pages
  # of the meals on either side by date when this meal is new, gone, or
  # moved: their next_id and prev_id (MealFormSerializer) point past it.
  # That is how the last meal's "next" arrow wakes up when the nightly
  # job adds the next rotation. Every month that shows this meal's
  # rotation can be stale too (#note_rotation_months).
  sig { void }
  def note_live_update
    LiveUpdate.meal(id)
    LiveUpdate.calendar(date)
    # nil unless the date moved; LiveUpdate.calendar notes nothing for nil.
    old_date = saved_changes.dig('date', 0)
    LiveUpdate.calendar(old_date)
    # nil unless the meal moved to another rotation. No form or task does
    # that; the console can.
    old_rotation_id = saved_changes.dig('rotation_id', 0)

    return unless destroyed? || previously_new_record? || old_date || old_rotation_id

    [date, old_date].compact.each { |day| neighbour_ids(day).each { |neighbour| LiveUpdate.meal(neighbour) } }
    note_rotation_months(old_rotation_id)
  end

  # A rotation's chip on the calendar runs from its first meal to its
  # last (RotationSerializer), and a month shows the chip when one of the
  # rotation's meals is in the month's six weeks. So a meal that is new,
  # deleted, moved, or put in another rotation can change the chip on a
  # month far from its own date: a new meal after a rotation's last meal
  # makes the chip longer on every month that shows the rotation (#144).
  #
  # This notes every day from the first to the last meal the rotation has
  # now, after this write (both rotations, when the meal changed
  # rotation). That covers every month that still shows the rotation. A
  # month that showed it only because of this meal, at its old date or
  # before it was deleted, holds that date, and the LiveUpdate.calendar
  # calls in #note_live_update note it. Community#calendar_cache_version
  # counts the same meals.
  sig { params(old_rotation_id: T.nilable(Integer)).void }
  def note_rotation_months(old_rotation_id)
    # Each date needs a name: unnamed, Postgres calls the MAX column
    # "max", and pick then reads it with the type of meals.max, an
    # integer. old_rotation_id is usually nil, and nil matches no meal:
    # every meal has a rotation.
    first, last = Meal.where(rotation_id: [rotation_id, old_rotation_id])
                      .pick('MIN(meals.date) AS first_meal_date', 'MAX(meals.date) AS last_meal_date')
    LiveUpdate.calendar_range(first, last)
  end

  # The meals just before and just after `day`, other than this one. No
  # two meals share a date (index_meals_on_date), so the date alone
  # orders them.
  sig { params(day: Date).returns(T::Array[Integer]) }
  def neighbour_ids(day)
    others = Meal.where.not(id: id)
    [
      others.where(date: ...day).order(date: :desc).pick(:id),
      others.where(date: (day + 1)..).order(:date).pick(:id)
    ].compact
  end

  # DERIVED DATA — all computed from source, no cached columns.

  sig { returns(Integer) }
  def multiplier
    if meal_residents.loaded? && guests.loaded?
      meal_residents.sum { |mr| T.must(mr.multiplier) } + guests.sum { |guest| T.must(guest.multiplier) }
    else
      T.cast(meal_residents.sum(:multiplier) + guests.sum(:multiplier), Integer)
    end
  end

  sig { returns(Integer) }
  def attendees_count
    if meal_residents.loaded? && guests.loaded?
      meal_residents.size + guests.size
    else
      meal_residents.count + guests.count
    end
  end

  # size, not count: count always runs a COUNT query, and the admin meal
  # list preloads bills (scoped_collection in app/admin/meal.rb), so that
  # was one query per row. size counts the loaded rows when they are
  # loaded, and runs one COUNT query when they are not.
  sig { returns(Integer) }
  def bills_count
    bills.size
  end

  # No cost methods here on purpose. What a meal costs is MealLedger's
  # arithmetic; screens read it (or the stored meal_charges of a settled
  # meal) through MealCostSummary. A convenience copy on this model is
  # how the math ended up living in three places (#48).

  # An open meal moved to another date is a meal on a different day, and a
  # price band is the band for the day someone eats: every attendance row
  # takes the band for the new date (Resident#multiplier_on). A settled
  # meal cannot move (FROZEN_WHEN_RECONCILED), so a settled charge never
  # changes. Guests keep theirs: a guest's band is what the admin set.
  #
  # A closed meal is stamped again too. Its freeze refuses a new price for
  # the people who were on it when it closed (ClosedMealAttendanceFreeze),
  # because a person changing a price moves every other eater's share. A
  # move is not that: the band follows the date by rule, and only an admin
  # moves a meal. So each row goes through as an admin correction.
  sig { void }
  def restamp_attendance_for_new_date
    date = T.must(self.date)
    # No includes(:resident): goldiloader loads the batch's residents in
    # one query on its own (spec/requests/admin/meal_move_spec.rb moves six
    # rows under prosopite). A row already at the band writes nothing:
    # update! skips the UPDATE when no attribute changed.
    meal_residents.find_each do |row|
      row.admin_correction = true
      row.update!(multiplier: T.must(row.resident).multiplier_on(date))
    end
  end

  sig { returns(T::Boolean) }
  def reconciled?
    reconciliation_id.present?
  end

  sig { returns(T::Boolean) }
  def cancelled?
    !cancelled_at.nil?
  end

  # Cancel this dinner (ADR 0011 rule 11). Its sign-ups and guests stay,
  # and nobody is charged for it. Nothing happens to a dinner that is
  # cancelled already, so a second tap or a retry keeps the first time.
  sig { void }
  def cancel!
    update!(cancelled_at: Time.current) unless cancelled?
  end

  # Bring a cancelled dinner back as it was. Nothing happens to one that
  # is not cancelled. A settled dinner refuses both (FROZEN_WHEN_RECONCILED).
  sig { void }
  def restore!
    update!(cancelled_at: nil) if cancelled?
  end

  # The save that cancels the dinner: no cancelled_at in the database, and
  # one now. The trigger comeals_protect_settled_meal asks the same two
  # things.
  sig { returns(T::Boolean) }
  def cancelling?
    cancelled_at_in_database.nil? && !cancelled_at.nil?
  end

  # Read from the bills table, not the loaded bills: a cook may have
  # entered a cost since this meal was loaded. Every bill write changes
  # the meal row (the child-write trigger, comeals_reject_settled_child_write, and `touch:
  # true`). So when this cancel locks the meal first, as every cancel in
  # the app does (FOR UPDATE), a cost saved at the same moment either
  # commits while this cancel waits for the lock, and the cancel then
  # fails as a conflict (the API tries again and reads the cost; admin
  # says to try again), or the cost waits for the cancel and is then
  # refused. Without that lock (Meal#cancel! from the console), the
  # cancel's own UPDATE waits for the cost's change to the meal row and
  # then fails as a conflict (spec/db/cancel_against_a_cost_race_spec.rb).
  sig { void }
  def refuse_cancelling_with_money
    return unless Bill.where(meal_id: id, no_cost: false).where(Bill.arel_table[:amount].gt(0)).exists?

    errors.add(:base, "A cook spent money on this dinner, so it can't be cancelled.")
  end

  sig { void }
  def refuse_changes_while_cancelled
    return if cancelled_at_in_database.nil? || cancelled_at.nil?
    return if (changes_to_save.keys - CHANGEABLE_WHEN_CANCELLED).empty?

    errors.add(:base, CancelledDinnerFreeze::MESSAGE)
  end

  # Its sign-ups and guests are frozen while it is cancelled, so the
  # destroy cascade would stop at the first one. Refuse up front instead.
  # A cancelled dinner is the record that it was planned and called off;
  # to delete it, restore it first.
  sig { void }
  def reject_destroy_if_cancelled
    return unless cancelled?

    errors.add(:base, 'This dinner is cancelled. Restore it before deleting it.')
    throw(:abort)
  end

  # Guards the meal row itself once settled. Checks the DATABASE value of
  # reconciliation_id, not the in-memory one, so reconciling an unreconciled
  # meal (nil -> id) stays legal at the model layer.
  sig { void }
  def reject_frozen_changes_if_reconciled
    return if reconciliation_id_in_database.nil?

    frozen = changes_to_save.keys & FROZEN_WHEN_RECONCILED
    return if frozen.empty?

    errors.add(:base, "Meal has been reconciled. #{frozen.to_sentence} cannot change.")
    throw(:abort)
  end

  # Destroying a settled meal would erase settled source data (and cascade
  # into its bills and attendance rows). Corrections happen as new entries.
  sig { void }
  def reject_destroy_if_reconciled
    return unless reconciled?

    errors.add(:base, 'Meal has been reconciled.')
    throw(:abort)
  end

  # A closed meal's attendance is frozen (ClosedMealAttendanceFreeze), so its
  # destroy could never complete anyway — the cascade would abort on the
  # first frozen row. Refuse up front with a clear reason instead. To delete
  # a closed meal that never happened, reopen it first — two deliberate steps.
  sig { void }
  def reject_destroy_if_closed
    return unless closed?

    errors.add(:base, 'Meal has been closed. Reopen it before deleting.')
    throw(:abort)
  end

  # Columns that are gone. A row that changed only these says nothing a
  # person did: a script set start_time on every meal in 2018, and
  # bills_count was a counter. "Start time set to 6:00 pm" could also
  # disagree with the community's dinner time. So the history leaves such
  # rows out; they stay in the table (#155).
  COLUMNS_GONE = T.let(%w[start_time bills_count].freeze, T::Array[String])

  sig { returns(T::Array[Audited::Audit]) }
  def total_audits
    # Newest first; two audits written in the same instant keep id order.
    shown = audits.reject do |audit|
      changed = audit.audited_changes.keys
      changed.any? && (changed - COLUMNS_GONE).empty?
    end
    (associated_audits + shown).sort_by { |audit| [audit.created_at, audit.id] }.reverse
  end

  # HELPERS
  sig { returns(T::Boolean) }
  def another_meal_in_this_rotation_has_less_than_two_cooks?
    Meal.not_cancelled.where(rotation_id: rotation_id).where.not(id: id)
        .left_joins(:bills)
        .group(:id)
        .having('COUNT(bills.id) < 2')
        .exists?
  end
end
