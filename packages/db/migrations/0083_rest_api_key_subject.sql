-- Bind new REST credentials to an existing user in the same organization.
-- Existing organization-only API keys remain unbound and cannot authenticate
-- as REST credentials. Deleting the user deletes the associated credentials;
-- changing the user's organization is blocked while credentials exist.
ALTER TABLE api_key ADD COLUMN subject_user_id text;
ALTER TABLE api_key ADD CONSTRAINT api_key_subject_org_fk
  FOREIGN KEY (org_id, subject_user_id) REFERENCES auth_user (org_id, id)
  ON DELETE CASCADE;
CREATE INDEX idx_api_key_subject_org ON api_key (org_id, subject_user_id)
  WHERE subject_user_id IS NOT NULL;