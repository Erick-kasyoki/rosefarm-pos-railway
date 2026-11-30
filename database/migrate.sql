-- Upgrade for databases created with the older schema (whole-number quantities, no units).
-- setup.php runs this every time. It is safe to run again and never deletes data.
ALTER TABLE products   ADD COLUMN IF NOT EXISTS unit VARCHAR(20) NOT NULL DEFAULT 'pc';
ALTER TABLE products   ALTER COLUMN stock         TYPE NUMERIC(12,3);
ALTER TABLE products   ALTER COLUMN reorder_level TYPE NUMERIC(12,3);
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS unit VARCHAR(20) NOT NULL DEFAULT 'pc';
ALTER TABLE sale_items ALTER COLUMN qty TYPE NUMERIC(12,3);

-- Manager role + expenses (added in the second release).
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','manager','cashier'));
CREATE TABLE IF NOT EXISTS expenses (
    id             SERIAL PRIMARY KEY,
    expense_date   DATE          NOT NULL DEFAULT CURRENT_DATE,
    category       VARCHAR(60)   NOT NULL,
    description    VARCHAR(255)  NOT NULL DEFAULT '',
    amount         NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    payment_method VARCHAR(20)   NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','bank','mpesa')),
    user_id        INT REFERENCES users(id) ON DELETE SET NULL,
    created_at     TIMESTAMP     NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses (expense_date);

-- Suppliers and stock receiving (third release).
CREATE TABLE IF NOT EXISTS suppliers (
    id         SERIAL PRIMARY KEY,
    name       VARCHAR(120) NOT NULL,
    phone      VARCHAR(30),
    email      VARCHAR(120),
    address    VARCHAR(255),
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier_id INT REFERENCES suppliers(id) ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS stock_receipts (
    id            SERIAL PRIMARY KEY,
    product_id    INT REFERENCES products(id) ON DELETE SET NULL,
    product_name  VARCHAR(150) NOT NULL,
    qty           NUMERIC(12,3) NOT NULL CHECK (qty > 0),
    cost          NUMERIC(12,2) NOT NULL DEFAULT 0,
    supplier_id   INT REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name VARCHAR(120),
    note          VARCHAR(255),
    user_id       INT REFERENCES users(id) ON DELETE SET NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_receipts_created ON stock_receipts (created_at);


-- Customers: first name, last name, address (fourth release). Existing names are split on the first space.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS first_name VARCHAR(60);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_name  VARCHAR(60);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS address    VARCHAR(255);
UPDATE customers SET first_name = split_part(name, ' ', 1),
                     last_name  = NULLIF(trim(substr(name, length(split_part(name, ' ', 1)) + 1)), '')
 WHERE first_name IS NULL;

-- Login throttling and sign-up limits (deployment release).
CREATE TABLE IF NOT EXISTS login_attempts (
    id         SERIAL PRIMARY KEY,
    ip         VARCHAR(45) NOT NULL,
    username   VARCHAR(50) NOT NULL DEFAULT '',
    kind       VARCHAR(10) NOT NULL DEFAULT 'login',
    created_at TIMESTAMP   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts (kind, ip, created_at);

-- M-Pesa (Daraja STK push). Each prompt sent to a customer's phone is one row; the sale is created when it is paid.
ALTER TABLE sales ADD COLUMN IF NOT EXISTS mpesa_receipt VARCHAR(30);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS mpesa_phone   VARCHAR(15);
CREATE TABLE IF NOT EXISTS mpesa_payments (
    id                  SERIAL PRIMARY KEY,
    checkout_request_id VARCHAR(80) NOT NULL UNIQUE,
    merchant_request_id VARCHAR(80),
    phone               VARCHAR(15) NOT NULL,
    amount              NUMERIC(12,2) NOT NULL,
    payload             JSONB NOT NULL,          -- the cart exactly as the cashier sent it
    user_id             INT REFERENCES users(id) ON DELETE SET NULL,
    status              VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','cancelled','review')),
    result_desc         VARCHAR(255),
    mpesa_receipt       VARCHAR(30),
    sale_id             INT REFERENCES sales(id) ON DELETE SET NULL,
    created_at          TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_mpesa_created ON mpesa_payments (created_at);

-- Performance indexes and data-integrity guards (release 8). Safe to run again.
CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items (product_id);
CREATE INDEX IF NOT EXISTS idx_sales_user ON sales (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sales_status ON sales (status, created_at);
CREATE INDEX IF NOT EXISTS idx_receipts_product ON stock_receipts (product_id);
CREATE INDEX IF NOT EXISTS idx_mpesa_status ON mpesa_payments (status);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers (LOWER(name));
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'products_stock_nonneg') THEN
    ALTER TABLE products ADD CONSTRAINT products_stock_nonneg CHECK (stock >= 0) NOT VALID;
  END IF;
END $$;

-- Release 9: activity log, sale returns, duplicate-sale protection, purchase batches. Safe to run again.
CREATE TABLE IF NOT EXISTS activity_log (
    id         SERIAL PRIMARY KEY,
    user_id    INT REFERENCES users(id) ON DELETE SET NULL,
    username   VARCHAR(50),
    action     VARCHAR(60) NOT NULL,
    entity     VARCHAR(40),
    entity_id  INT,
    detail     VARCHAR(500),
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log (created_at);
CREATE TABLE IF NOT EXISTS sale_returns (
    id           SERIAL PRIMARY KEY,
    sale_id      INT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    sale_item_id INT NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
    product_id   INT REFERENCES products(id) ON DELETE SET NULL,
    qty          NUMERIC(12,3) NOT NULL CHECK (qty > 0),
    refund       NUMERIC(12,2) NOT NULL,          -- money handed back (incl. tax share)
    refund_net   NUMERIC(12,2) NOT NULL,          -- revenue reversed (excl. tax)
    cost         NUMERIC(12,2) NOT NULL DEFAULT 0, -- cost of the goods that came back
    reason       VARCHAR(255),
    user_id      INT REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_returns_sale ON sale_returns (sale_id);
CREATE INDEX IF NOT EXISTS idx_returns_item ON sale_returns (sale_item_id);
CREATE INDEX IF NOT EXISTS idx_returns_created ON sale_returns (created_at);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS client_key VARCHAR(60);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_client_key ON sales (user_id, client_key) WHERE client_key IS NOT NULL;
ALTER TABLE stock_receipts ADD COLUMN IF NOT EXISTS batch_no VARCHAR(20);
CREATE SEQUENCE IF NOT EXISTS purchase_seq START 1;
