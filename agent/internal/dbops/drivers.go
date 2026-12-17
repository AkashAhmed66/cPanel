package dbops

import (
	"fmt"
	"strings"
)

func sh(cmd string) []string { return []string{"sh", "-c", cmd} }

// ---------------- PostgreSQL ----------------

type pgDriver struct{}

var pgClient = []string{"psql", "-U", "postgres", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-t", "-A"}

func pg(sql string) *script                { return &script{cmd: pgClient, stdin: sql} }
func (pgDriver) systemDatabases() []string { return []string{"postgres", "template0", "template1"} }
func (pgDriver) info() *script             { return pg("select version();") }
func (pgDriver) createDatabase(n string) *script {
	return pg(fmt.Sprintf(`CREATE DATABASE "%s";`, n))
}
func (pgDriver) dropDatabase(n string) *script {
	return pg(fmt.Sprintf(`DROP DATABASE "%s" WITH (FORCE);`, n))
}
func (pgDriver) listDatabases() *script {
	return pg(`SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' ORDER BY 1;`)
}
func (pgDriver) listUsers() *script {
	return pg(`SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname NOT LIKE 'pg\_%' AND rolname <> 'postgres' ORDER BY 1;`)
}
func (pgDriver) createUser(a Args) *script {
	var b strings.Builder
	fmt.Fprintf(&b, "DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '%s') THEN CREATE ROLE \"%s\" LOGIN; END IF; END $$;\n", a.Name, a.Name)
	fmt.Fprintf(&b, "ALTER ROLE \"%s\" WITH LOGIN PASSWORD '%s';\n", a.Name, a.Password)
	fmt.Fprintf(&b, "GRANT CONNECT ON DATABASE \"%s\" TO \"%s\";\n\\c \"%s\"\n", a.Database, a.Name, a.Database)
	// start from nothing so changing readwrite to readonly really removes write access
	fmt.Fprintf(&b, "REVOKE ALL ON ALL TABLES IN SCHEMA public FROM \"%s\";\nREVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM \"%s\";\n", a.Name, a.Name)
	if a.Privilege == "readwrite" {
		fmt.Fprintf(&b, "GRANT USAGE, CREATE ON SCHEMA public TO \"%[1]s\";\nGRANT ALL ON ALL TABLES IN SCHEMA public TO \"%[1]s\";\nGRANT ALL ON ALL SEQUENCES IN SCHEMA public TO \"%[1]s\";\n", a.Name)
		fmt.Fprintf(&b, "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO \"%[1]s\";\nALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO \"%[1]s\";\n", a.Name)
	} else {
		fmt.Fprintf(&b, "REVOKE CREATE ON SCHEMA public FROM \"%[1]s\";\nGRANT USAGE ON SCHEMA public TO \"%[1]s\";\nGRANT SELECT ON ALL TABLES IN SCHEMA public TO \"%[1]s\";\n", a.Name)
		fmt.Fprintf(&b, "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO \"%[1]s\";\n", a.Name)
	}
	return pg(b.String())
}
func (pgDriver) dropUser(n, db string) *script {
	var b strings.Builder
	if db != "" {
		fmt.Fprintf(&b, "\\c \"%s\"\nDROP OWNED BY \"%s\";\n\\c postgres\n", db, n)
	}
	fmt.Fprintf(&b, "DROP ROLE IF EXISTS \"%s\";\n", n)
	return pg(b.String())
}

// One SQL stream for every non-system database. Ownership and grants are left out so the dump restores into a fresh
// instance; the panel re-applies its users afterwards.
func (pgDriver) dump() *script {
	return &script{cmd: sh(`psql -U postgres -At -c "select datname from pg_database where not datistemplate and datname <> 'postgres' order by 1" | while read -r d; do [ -n "$d" ] || continue; pg_dump -U postgres --create --clean --if-exists --no-owner --no-privileges "$d" || exit 1; done`)}
}
func (pgDriver) restore() *script {
	return &script{cmd: []string{"psql", "-U", "postgres", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", "postgres"}}
}
func (pgDriver) prepareRestore() *script {
	return pg(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IS NOT NULL AND datname <> 'postgres' AND pid <> pg_backend_pid();`)
}

// ---------------- MySQL / MariaDB ----------------

type myDriver struct{ bin, pwVar string }

func (d myDriver) cli() []string {
	return sh(fmt.Sprintf(`MYSQL_PWD="$%s" exec %s -uroot -N -B`, d.pwVar, d.bin))
}
func (d myDriver) sql(s string) *script { return &script{cmd: d.cli(), stdin: s} }

const mySystem = `'mysql','sys','information_schema','performance_schema'`

func (myDriver) systemDatabases() []string {
	return []string{"mysql", "sys", "information_schema", "performance_schema"}
}
func (d myDriver) info() *script { return d.sql("SELECT VERSION();") }
func (d myDriver) createDatabase(n string) *script {
	return d.sql(fmt.Sprintf("CREATE DATABASE `%s`;", n))
}
func (d myDriver) dropDatabase(n string) *script {
	return d.sql(fmt.Sprintf("DROP DATABASE `%s`;", n))
}
func (d myDriver) listDatabases() *script {
	return d.sql(fmt.Sprintf("SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN (%s) ORDER BY 1;", mySystem))
}
func (d myDriver) listUsers() *script {
	return d.sql("SELECT user FROM mysql.user WHERE host = '%' AND user NOT IN ('root','mysql.sys','mysql.session','mysql.infoschema','mariadb.sys') ORDER BY 1;")
}
func (d myDriver) createUser(a Args) *script {
	priv := "ALL"
	if a.Privilege == "readonly" {
		priv = "SELECT, SHOW VIEW"
	}
	return d.sql(fmt.Sprintf("CREATE USER IF NOT EXISTS '%[1]s'@'%%' IDENTIFIED BY '%[2]s';\nALTER USER '%[1]s'@'%%' IDENTIFIED BY '%[2]s';\nREVOKE ALL PRIVILEGES, GRANT OPTION FROM '%[1]s'@'%%';\nGRANT %[4]s ON `%[3]s`.* TO '%[1]s'@'%%';\nFLUSH PRIVILEGES;\n", a.Name, a.Password, a.Database, priv))
}
func (d myDriver) dropUser(n, _ string) *script {
	return d.sql(fmt.Sprintf("DROP USER IF EXISTS '%s'@'%%';\nFLUSH PRIVILEGES;\n", n))
}
func (d myDriver) dump() *script {
	tools := map[string]string{"mysql": "mysqldump", "mariadb": "mariadb-dump"}
	return &script{cmd: sh(fmt.Sprintf(`export MYSQL_PWD="$%[1]s"
dbs=$(%[2]s -uroot -N -B -e "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN (%[3]s)") || exit 1
[ -n "$dbs" ] || exit 0
exec %[4]s -uroot --single-transaction --routines --events --triggers --databases $dbs`, d.pwVar, d.bin, mySystem, tools[d.bin]))}
}
func (d myDriver) restore() *script {
	return &script{cmd: sh(fmt.Sprintf(`MYSQL_PWD="$%s" exec %s -uroot`, d.pwVar, d.bin))}
}
func (d myDriver) prepareRestore() *script { return nil }

// ---------------- MongoDB ----------------

type mongoDriver struct{}

const mongoAuth = `-u root -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin`

func mongo(js string) *script {
	// --file /dev/stdin runs the piped text as a script; plain stdin would echo an interactive prompt for every line
	return &script{cmd: sh(`exec mongosh --quiet ` + mongoAuth + ` --file /dev/stdin`), stdin: "try {\n" + js + "\n} catch (e) { print('PANEL_ERROR: ' + e.message); quit(1); }\n"}
}
func (mongoDriver) systemDatabases() []string { return []string{"admin", "local", "config"} }
func (mongoDriver) info() *script             { return mongo("print(db.version());") }
func (mongoDriver) createDatabase(n string) *script {
	return mongo(fmt.Sprintf("const d = db.getSiblingDB('%s'); if (!d.getCollectionNames().includes('_panel')) d.createCollection('_panel');", n))
}
func (mongoDriver) dropDatabase(n string) *script {
	return mongo(fmt.Sprintf("db.getSiblingDB('%s').dropDatabase();", n))
}
func (mongoDriver) listDatabases() *script {
	return mongo("db.adminCommand({listDatabases: 1}).databases.map(d => d.name).filter(n => !['admin','local','config'].includes(n)).sort().forEach(n => print(n));")
}
func (mongoDriver) listUsers() *script {
	return mongo("db.getSiblingDB('admin').getUsers().users.filter(u => u.user !== 'root').map(u => u.user).sort().forEach(n => print(n));")
}
func (mongoDriver) createUser(a Args) *script {
	role := "readWrite"
	if a.Privilege == "readonly" {
		role = "read"
	}
	return mongo(fmt.Sprintf("const a = db.getSiblingDB('admin'); const roles = [{ role: '%[4]s', db: '%[3]s' }]; if (a.getUser('%[1]s')) a.updateUser('%[1]s', { pwd: '%[2]s', roles }); else a.createUser({ user: '%[1]s', pwd: '%[2]s', roles });", a.Name, a.Password, a.Database, role))
}
func (mongoDriver) dropUser(n, _ string) *script {
	return mongo(fmt.Sprintf("const a = db.getSiblingDB('admin'); if (a.getUser('%s')) a.dropUser('%s');", n, n))
}
func (mongoDriver) dump() *script {
	return &script{cmd: sh(`exec mongodump ` + mongoAuth + ` --archive --quiet`)}
}
func (mongoDriver) restore() *script {
	return &script{cmd: sh(`exec mongorestore ` + mongoAuth + ` --archive --drop --quiet --nsExclude 'admin.*' --nsExclude 'config.*'`)}
}
func (mongoDriver) prepareRestore() *script { return nil }

// ---------------- ClickHouse ----------------

type chDriver struct{}

func ch(sql string) *script {
	return &script{cmd: sh(`exec clickhouse-client --user default --password "$CLICKHOUSE_PASSWORD" --multiquery`), stdin: sql}
}
func (chDriver) systemDatabases() []string {
	return []string{"system", "information_schema", "INFORMATION_SCHEMA", "default"}
}
func (chDriver) info() *script { return ch("SELECT version();") }
func (chDriver) createDatabase(n string) *script {
	return ch(fmt.Sprintf("CREATE DATABASE IF NOT EXISTS `%s`;", n))
}
func (chDriver) dropDatabase(n string) *script {
	return ch(fmt.Sprintf("DROP DATABASE IF EXISTS `%s`;", n))
}
func (chDriver) listDatabases() *script {
	return ch("SELECT name FROM system.databases WHERE name NOT IN ('system','information_schema','INFORMATION_SCHEMA','default') ORDER BY name;")
}
func (chDriver) listUsers() *script {
	return ch("SELECT name FROM system.users WHERE storage = 'local_directory' AND name != 'default' ORDER BY name;")
}
func (chDriver) createUser(a Args) *script {
	priv := "ALL"
	if a.Privilege == "readonly" {
		priv = "SELECT"
	}
	return ch(fmt.Sprintf("CREATE USER IF NOT EXISTS `%[1]s` IDENTIFIED BY '%[2]s';\nALTER USER `%[1]s` IDENTIFIED BY '%[2]s';\nREVOKE ALL ON *.* FROM `%[1]s`;\nGRANT %[4]s ON `%[3]s`.* TO `%[1]s`;\n", a.Name, a.Password, a.Database, priv))
}
func (chDriver) dropUser(n, _ string) *script { return ch(fmt.Sprintf("DROP USER IF EXISTS `%s`;", n)) }
func (chDriver) dump() *script                { return nil }
func (chDriver) restore() *script             { return nil }
func (chDriver) prepareRestore() *script      { return nil }

// ---------------- Redis / Valkey (single credential; volume backups) ----------------

type kvDriver struct{ cli, pwVar, versionKey string }

func (kvDriver) systemDatabases() []string { return nil }
func (d kvDriver) info() *script {
	return &script{cmd: sh(fmt.Sprintf(`%s -a "$%s" --no-auth-warning info server | grep '^%s'`, d.cli, d.pwVar, d.versionKey))}
}
func (kvDriver) createDatabase(string) *script   { return nil }
func (kvDriver) dropDatabase(string) *script     { return nil }
func (kvDriver) listDatabases() *script          { return nil }
func (kvDriver) createUser(Args) *script         { return nil }
func (kvDriver) dropUser(string, string) *script { return nil }
func (kvDriver) listUsers() *script              { return nil }
func (kvDriver) dump() *script                   { return nil }
func (kvDriver) restore() *script                { return nil }
func (kvDriver) prepareRestore() *script         { return nil }

// ---------------- Elasticsearch / OpenSearch (single credential; volume backups) ----------------

type searchDriver struct{ user, pwVar string }

func (searchDriver) systemDatabases() []string { return nil }
func (d searchDriver) info() *script {
	return &script{cmd: sh(fmt.Sprintf(`curl -fsu "%s:$%s" http://localhost:9200/ | grep '"number"'`, d.user, d.pwVar))}
}
func (searchDriver) createDatabase(string) *script   { return nil }
func (searchDriver) dropDatabase(string) *script     { return nil }
func (searchDriver) listDatabases() *script          { return nil }
func (searchDriver) createUser(Args) *script         { return nil }
func (searchDriver) dropUser(string, string) *script { return nil }
func (searchDriver) listUsers() *script              { return nil }
func (searchDriver) dump() *script                   { return nil }
func (searchDriver) restore() *script                { return nil }
func (searchDriver) prepareRestore() *script         { return nil }
