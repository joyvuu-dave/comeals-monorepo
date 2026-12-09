# frozen_string_literal: true

require 'rails_helper'

# Every checked-in static HTML page in public/ and the SPA source page
# declare lang="en" on <html> (WCAG 3.1.1). public/index.html is a build
# output (and a stand-in during RSpec runs with no build), so it is left
# out and app/frontend/index.html is checked in its place.
RSpec.describe 'static HTML pages in public/ and app/frontend/index.html' do
  it 'sets lang="en" on every checked-in HTML page' do
    public_files = Rails.public_path.glob('*.html').reject { |file| file == SpaPage::PATH }.sort
    expect(public_files).not_to be_empty

    files = [*public_files, Rails.root.join('app/frontend/index.html')]

    missing = files.reject do |file|
      doc = Nokogiri::HTML5(file.read)
      doc.at_css('html')&.[]('lang') == 'en'
    end

    expect(missing.map { |file| file.relative_path_from(Rails.root).to_s }).to eq([])
  end
end
