-- ============================================================
--  ZISTA DATABASE SCHEMA
--  Run: mysql -u root -p < schema.sql
-- ============================================================

CREATE DATABASE IF NOT EXISTS zista_db CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE zista_db;

-- ------------------------------------------------------------
-- orders
-- Stores one row per Razorpay order (created before payment)
-- Status flow: created -> paid | failed
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS orders (
  id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  razorpay_order_id   VARCHAR(100) UNIQUE NOT NULL,
  razorpay_payment_id VARCHAR(100),
  razorpay_signature  VARCHAR(300),
  customer_name       VARCHAR(100),
  customer_email      VARCHAR(150),
  customer_phone      VARCHAR(20),
  total_amount        DECIMAL(10,2) NOT NULL,
  status              ENUM('created','paid','failed') NOT NULL DEFAULT 'created',
  created_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_status    (status),
  INDEX idx_email     (customer_email)
);

-- ------------------------------------------------------------
-- order_items
-- Line items belonging to an order
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_items (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id      INT UNSIGNED NOT NULL,
  product_id    INT NOT NULL,
  product_name  VARCHAR(200) NOT NULL,
  category      VARCHAR(50),
  unit_price    DECIMAL(10,2) NOT NULL,
  quantity      INT NOT NULL,
  subtotal      DECIMAL(10,2) NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
);

-- ------------------------------------------------------------
-- newsletter_subscribers
-- Unique email list from footer subscribe form
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email          VARCHAR(150) UNIQUE NOT NULL,
  subscribed_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
