-- Smart Placement Scheduler: schema matched to the supplied 52,250-row CSV dataset.
-- MySQL 8.0+, InnoDB. All source identifiers remain VARCHAR; no numeric ID coercion.
CREATE DATABASE IF NOT EXISTS placement_scheduler_final CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE placement_scheduler_final;
CREATE TABLE IF NOT EXISTS Users (
 user_id VARCHAR(20) PRIMARY KEY, name VARCHAR(120) NOT NULL, email VARCHAR(180) NOT NULL,
 phone VARCHAR(30), password_hash VARCHAR(255) NOT NULL, role VARCHAR(40) NOT NULL,
 INDEX idx_users_role(role), INDEX idx_users_email(email)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS Rooms (
 room_id VARCHAR(20) PRIMARY KEY, building VARCHAR(80), floor INT, room_number VARCHAR(30),
 capacity INT NOT NULL, room_type VARCHAR(60), status VARCHAR(30) NOT NULL,
 CHECK(capacity >= 0), INDEX idx_rooms_status_capacity(status,capacity)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS Companies (
 company_id VARCHAR(20) PRIMARY KEY, company_name VARCHAR(180) NOT NULL,
 contact_person VARCHAR(120), email VARCHAR(180), phone VARCHAR(30), industry VARCHAR(100)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS PlacementDrives (
 drive_id VARCHAR(20) PRIMARY KEY, company_id VARCHAR(20) NOT NULL, job_role VARCHAR(160),
 drive_date DATE NOT NULL, start_time TIME, end_time TIME, min_cgpa DECIMAL(4,2),
 allowed_departments TEXT, status VARCHAR(30), created_by VARCHAR(20),
 CONSTRAINT fk_drive_company FOREIGN KEY(company_id) REFERENCES Companies(company_id),
 CONSTRAINT fk_drive_creator FOREIGN KEY(created_by) REFERENCES Users(user_id) ON DELETE SET NULL,
 INDEX idx_drive_date(drive_date), INDEX idx_drive_company(company_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS Students (
 student_id VARCHAR(20) PRIMARY KEY, user_id VARCHAR(20), roll_no VARCHAR(50) NOT NULL UNIQUE,
 department VARCHAR(100), year TINYINT, cgpa DECIMAL(4,2),
 CONSTRAINT fk_student_user FOREIGN KEY(user_id) REFERENCES Users(user_id) ON DELETE SET NULL,
 INDEX idx_student_dept(department)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS Bookings (
 booking_id VARCHAR(20) PRIMARY KEY, drive_id VARCHAR(20) NOT NULL, room_id VARCHAR(20) NOT NULL,
 booking_date DATE NOT NULL, start_time DATETIME NOT NULL, end_time DATETIME NOT NULL,
 expected_students INT NOT NULL, panel_size INT DEFAULT 1, status VARCHAR(30) NOT NULL,
 priority VARCHAR(30), booked_by VARCHAR(20),
 CONSTRAINT fk_booking_drive FOREIGN KEY(drive_id) REFERENCES PlacementDrives(drive_id),
 CONSTRAINT fk_booking_room FOREIGN KEY(room_id) REFERENCES Rooms(room_id),
 CONSTRAINT fk_booking_user FOREIGN KEY(booked_by) REFERENCES Users(user_id) ON DELETE SET NULL,
 CHECK(end_time > start_time), CHECK(expected_students >= 0),
 INDEX idx_booking_room_time(room_id,start_time,end_time), INDEX idx_booking_status(status), INDEX idx_booking_drive(drive_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS StudentBookings (
 student_booking_id VARCHAR(20) PRIMARY KEY, student_id VARCHAR(20) NOT NULL, booking_id VARCHAR(20) NOT NULL,
 status VARCHAR(30), CONSTRAINT fk_sb_student FOREIGN KEY(student_id) REFERENCES Students(student_id),
 CONSTRAINT fk_sb_booking FOREIGN KEY(booking_id) REFERENCES Bookings(booking_id),
 INDEX idx_sb_booking(booking_id), INDEX idx_sb_student_booking(student_id,booking_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS Conflicts (
 conflict_id VARCHAR(20) PRIMARY KEY, booking_id VARCHAR(20), conflicting_booking_id VARCHAR(20),
 student_id VARCHAR(20), conflict_type VARCHAR(50) NOT NULL, description TEXT, detected_at DATETIME, resolved_at DATETIME, resolution TEXT,
 CONSTRAINT fk_conf_booking FOREIGN KEY(booking_id) REFERENCES Bookings(booking_id) ON DELETE SET NULL,
 CONSTRAINT fk_conf_other_booking FOREIGN KEY(conflicting_booking_id) REFERENCES Bookings(booking_id) ON DELETE SET NULL,
 CONSTRAINT fk_conf_student FOREIGN KEY(student_id) REFERENCES Students(student_id) ON DELETE SET NULL,
 INDEX idx_conf_booking(booking_id), INDEX idx_conf_open(resolved_at), INDEX idx_conf_type(conflict_type)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS CascadeActions (
 cascade_id VARCHAR(20) PRIMARY KEY, trigger_booking_id VARCHAR(20) NOT NULL, affected_booking_id VARCHAR(20) NOT NULL,
 action_type VARCHAR(50) NOT NULL, old_room_id VARCHAR(20), new_room_id VARCHAR(20),
 old_start_time TIME, new_start_time TIME,
 status VARCHAR(30) NOT NULL, created_at DATETIME,
 CONSTRAINT fk_ca_trigger FOREIGN KEY(trigger_booking_id) REFERENCES Bookings(booking_id),
 CONSTRAINT fk_ca_affected FOREIGN KEY(affected_booking_id) REFERENCES Bookings(booking_id),
 CONSTRAINT fk_ca_old_room FOREIGN KEY(old_room_id) REFERENCES Rooms(room_id),
 CONSTRAINT fk_ca_new_room FOREIGN KEY(new_room_id) REFERENCES Rooms(room_id),
 INDEX idx_ca_status(status), INDEX idx_ca_trigger(trigger_booking_id)
) ENGINE=InnoDB;
