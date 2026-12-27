-- 1. New students start with "Just the basics" (the stored value stays 'easy'
--    for compatibility). Existing students keep the difficulty they chose.
alter table public.user_profiles
  alter column default_difficulty set default 'easy';

-- 2. Simplified explanations written with the older prompt lacked the
--    analogies and exam-focus sections. Clear the saved copies once so each
--    module is rewritten in the friendlier style the next time it is opened.
--    The original module text is not touched.
update public.modules
   set study_content = null
 where study_content is not null;
