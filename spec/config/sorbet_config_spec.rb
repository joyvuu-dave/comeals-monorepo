# frozen_string_literal: true

require 'rails_helper'

# Agent worktrees sit at .claude/worktrees/<name> inside the main checkout.
# sorbet/config checks `.`, so it must ignore .claude/ or `srb tc` in the
# main checkout reads every worktree and fails on duplicate definitions (#318).
RSpec.describe 'sorbet/config' do
  let(:lines) do
    Rails.root.join('sorbet/config')
         .readlines(chomp: true)
         .map(&:strip)
         .reject { it.empty? || it.start_with?('#') }
  end

  it 'ignores .claude/' do
    expect(lines).to include('--ignore=.claude/')
  end
end
