-- JAK - flowTracker backend, part 10: periodic progress reports.
-- Raised by the company (or by JAK on its behalf) and reviewed by JAK like any report.

insert into public.doc_types (code, name, family, page, raised_by, review_kind, sort) values
  ('DPR', 'Daily Progress Report',     'Progress reports', 'reports', 'company', 'report', 50),
  ('WPR', 'Weekly Progress Report',    'Progress reports', 'reports', 'company', 'report', 51),
  ('MPR', 'Monthly Progress Report',   'Progress reports', 'reports', 'company', 'report', 52),
  ('QPR', 'Quarterly Progress Report', 'Progress reports', 'reports', 'company', 'report', 53),
  ('YPR', 'Yearly Progress Report',    'Progress reports', 'reports', 'company', 'report', 54)
on conflict (code) do nothing;
