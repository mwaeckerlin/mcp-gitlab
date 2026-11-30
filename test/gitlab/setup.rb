# Runs inside the GitLab of the test stack through setup.sh, after `gitlab-ctl
# reconfigure`: allows access to the MCP server, creates the user mcp-tester, its
# private project mcp-tester/mcp-probe, a fine-grained personal access token with
# the permissions «MCP tool: Execute» and «Project: Read» on the personal
# projects of the user, and a legacy token with the scope `api`, and
# writes each token into its own file of the directory given as first argument.
# Runs again unchanged on a restart of the container.
require 'fileutils'

out = ARGV.fetch(0)
FileUtils.mkdir_p(out)

settings = ApplicationSetting.current
settings.update!(mcp_server_enabled: true) unless settings.mcp_server_enabled

admin = User.find_by_username!('root')
organization = Organizations::Organization.default_organization

user = User.find_by_username('mcp-tester')
unless user
  response = Users::CreateService.new(admin,
    name: 'MCP Tester', username: 'mcp-tester', email: 'mcp-tester@example.com',
    password: "Mcp-#{SecureRandom.hex(12)}-Aa1", skip_confirmation: true,
    organization_id: organization.id).execute
  raise "creating the user mcp-tester failed: #{response.message}" if response.error?

  user = response.payload[:user]
end

project = Project.find_by_full_path('mcp-tester/mcp-probe')
unless project
  project = Projects::CreateService.new(user,
    name: 'mcp-probe', path: 'mcp-probe', namespace_id: user.namespace.id,
    visibility_level: Gitlab::VisibilityLevel::PRIVATE, initialize_with_readme: true,
    organization_id: organization.id).execute
  raise "creating the project mcp-tester/mcp-probe failed: #{project.errors.full_messages.to_sentence}" unless project.persisted?
end

expires_at = 30.days.from_now.to_date

# a token is shown only when it is created, so a restart creates it again
def write_token(out, file, response)
  raise "creating #{file} failed: #{response.message}" if response.error?

  File.write(File.join(out, file), "#{response.payload[:personal_access_token].token}\n")
end

# since GitLab 19.6 a tool also needs the permission of the resource it acts
# on: get_project needs «Project: Read» on the personal projects of the user
write_token(out, 'gitlab_token', Authn::PersonalAccessTokens::CreateGranularService.new(
  current_user: user, organization: organization,
  granular_scopes: [
    Authz::GranularScope.new(organization: organization, access: :user, permissions: ['execute_mcp_tool']),
    Authz::GranularScope.new(organization: organization, namespace: user.namespace, access: :personal_projects,
      permissions: ['read_project'])
  ],
  params: { name: 'mcp-fine-grained', expires_at: expires_at }).execute)

write_token(out, 'gitlab_legacy_token', PersonalAccessTokens::CreateService.new(current_user: user, target_user: user,
  organization_id: organization.id,
  params: { name: 'mcp-legacy-api', scopes: ['api'], expires_at: expires_at }).execute)

puts "mcp-gitlab test setup: user #{user.username}, project #{project.full_path}, tokens in #{out}"
