-- Schema of the single-user (pre-ASC-60) production DB, generated from the old models.
CREATE TABLE goals (
	id INTEGER NOT NULL, 
	goals JSON NOT NULL, 
	constraints JSON NOT NULL, 
	updated_at DATETIME NOT NULL, 
	updated_by VARCHAR NOT NULL, 
	PRIMARY KEY (id)
);
CREATE TABLE health_entries (
	entry_id VARCHAR NOT NULL, 
	entry_date VARCHAR NOT NULL, 
	weight_kg FLOAT, 
	systolic INTEGER, 
	diastolic INTEGER, 
	pulse INTEGER, 
	sleep_minutes INTEGER, 
	sleep_quality INTEGER, 
	notes TEXT, 
	source VARCHAR NOT NULL, 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, 
	PRIMARY KEY (entry_id)
);
CREATE UNIQUE INDEX ix_health_entries_entry_date ON health_entries (entry_date);
CREATE TABLE outbox_events (
	outbox_id VARCHAR NOT NULL, 
	event_type VARCHAR NOT NULL, 
	payload JSON NOT NULL, 
	status VARCHAR NOT NULL, 
	created_at DATETIME NOT NULL, 
	sent_at DATETIME, 
	attempts INTEGER NOT NULL, 
	next_attempt_at DATETIME, 
	last_error TEXT, 
	PRIMARY KEY (outbox_id)
);
CREATE INDEX ix_outbox_events_status ON outbox_events (status);
CREATE TABLE routines (
	routine_id VARCHAR NOT NULL, 
	version INTEGER NOT NULL, 
	created_at DATETIME NOT NULL, 
	source VARCHAR NOT NULL, 
	reason TEXT, 
	days JSON NOT NULL, 
	is_current BOOLEAN NOT NULL, 
	eva_applied_at DATETIME, 
	acknowledged BOOLEAN NOT NULL, 
	PRIMARY KEY (routine_id)
);
CREATE INDEX ix_routines_is_current ON routines (is_current);
CREATE TABLE session_delays (
	delay_id VARCHAR NOT NULL, 
	from_date VARCHAR NOT NULL, 
	to_date VARCHAR NOT NULL, 
	session_type VARCHAR NOT NULL, 
	label VARCHAR, 
	negated_type VARCHAR, 
	negated_label VARCHAR, 
	created_at DATETIME NOT NULL, 
	reverted_at DATETIME, 
	routine_version INTEGER, 
	PRIMARY KEY (delay_id)
);
CREATE INDEX ix_session_delays_from_date ON session_delays (from_date);
CREATE INDEX ix_session_delays_to_date ON session_delays (to_date);
CREATE TABLE session_logs (
	log_id VARCHAR NOT NULL, 
	logged_at DATETIME NOT NULL, 
	session_date VARCHAR NOT NULL, 
	day_of_week VARCHAR NOT NULL, 
	session_type VARCHAR NOT NULL, 
	label VARCHAR, 
	status VARCHAR, 
	swap_reason VARCHAR, 
	readiness VARCHAR, 
	day_context VARCHAR NOT NULL, 
	variant VARCHAR, 
	duration_minutes INTEGER, 
	rounds_completed INTEGER, 
	rating INTEGER, 
	notes TEXT, 
	source VARCHAR NOT NULL, 
	health_metrics JSON NOT NULL, 
	routine_version INTEGER, 
	PRIMARY KEY (log_id)
);
CREATE INDEX ix_session_logs_session_date ON session_logs (session_date);
