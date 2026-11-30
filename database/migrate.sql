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

-- Release 8: customer groups, credit sales and debt payments, sale returns, stock adjustments.
CREATE TABLE IF NOT EXISTS customer_groups (
    id          SERIAL PRIMARY KEY,
    name        VARCHAR(80) NOT NULL UNIQUE,
    description VARCHAR(255),
    created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS group_id INT REFERENCES customer_groups(id) ON DELETE SET NULL;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS amount_due NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE sales DROP CONSTRAINT IF EXISTS sales_payment_method_check;
ALTER TABLE sales ADD CONSTRAINT sales_payment_method_check CHECK (payment_method IN ('cash','card','mpesa','credit'));
ALTER TABLE sale_items ADD COLUMN IF NOT EXISTS returned_qty NUMERIC(12,3) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales (customer_id);

CREATE TABLE IF NOT EXISTS customer_payments (
    id          SERIAL PRIMARY KEY,
    customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    amount      NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    method      VARCHAR(20) NOT NULL DEFAULT 'cash',
    note        VARCHAR(255),
    user_id     INT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cpay_customer ON customer_payments (customer_id, created_at);

CREATE SEQUENCE IF NOT EXISTS return_seq START 1;
CREATE TABLE IF NOT EXISTS sale_returns (
    id            SERIAL PRIMARY KEY,
    return_no     VARCHAR(20) NOT NULL UNIQUE,
    sale_id       INT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    total         NUMERIC(12,2) NOT NULL,
    refund_method VARCHAR(20) NOT NULL DEFAULT 'cash',
    reason        VARCHAR(255),
    user_id       INT REFERENCES users(id) ON DELETE SET NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_returns_sale ON sale_returns (sale_id);
CREATE TABLE IF NOT EXISTS sale_return_items (
    id           SERIAL PRIMARY KEY,
    return_id    INT NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
    sale_item_id INT REFERENCES sale_items(id) ON DELETE SET NULL,
    product_id   INT REFERENCES products(id) ON DELETE SET NULL,
    name         VARCHAR(150) NOT NULL,
    unit         VARCHAR(20) NOT NULL DEFAULT 'pc',
    qty          NUMERIC(12,3) NOT NULL CHECK (qty > 0),
    price        NUMERIC(12,2) NOT NULL,
    line_total   NUMERIC(12,2) NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_adjustments (
    id           SERIAL PRIMARY KEY,
    product_id   INT REFERENCES products(id) ON DELETE SET NULL,
    product_name VARCHAR(150) NOT NULL,
    old_qty      NUMERIC(12,3) NOT NULL,
    new_qty      NUMERIC(12,3) NOT NULL,
    note         VARCHAR(255),
    user_id      INT REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_adj_created ON stock_adjustments (created_at);

-- Release 9: purchases, supplies, expense workflow (approval / payments / recurring).
CREATE SEQUENCE IF NOT EXISTS purchase_seq START 1;
CREATE TABLE IF NOT EXISTS purchases (
    id            SERIAL PRIMARY KEY,
    po_no         VARCHAR(20) NOT NULL UNIQUE,
    supplier_id   INT REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name VARCHAR(120),
    order_date    DATE NOT NULL DEFAULT CURRENT_DATE,
    expected_date DATE,
    status        VARCHAR(12) NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','partial','received','cancelled')),
    total         NUMERIC(12,2) NOT NULL DEFAULT 0,
    paid_amount   NUMERIC(12,2) NOT NULL DEFAULT 0,
    notes         VARCHAR(255),
    user_id       INT REFERENCES users(id) ON DELETE SET NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases (order_date);
CREATE TABLE IF NOT EXISTS purchase_items (
    id           SERIAL PRIMARY KEY,
    purchase_id  INT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
    product_id   INT REFERENCES products(id) ON DELETE SET NULL,
    name         VARCHAR(150) NOT NULL,
    unit         VARCHAR(20) NOT NULL DEFAULT 'pc',
    qty          NUMERIC(12,3) NOT NULL CHECK (qty > 0),
    received_qty NUMERIC(12,3) NOT NULL DEFAULT 0,
    returned_qty NUMERIC(12,3) NOT NULL DEFAULT 0,
    cost         NUMERIC(12,2) NOT NULL DEFAULT 0,
    line_total   NUMERIC(12,2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_purchase_items_p ON purchase_items (purchase_id);
CREATE TABLE IF NOT EXISTS purchase_returns (
    id          SERIAL PRIMARY KEY,
    purchase_id INT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
    total       NUMERIC(12,2) NOT NULL DEFAULT 0,
    reason      VARCHAR(255),
    user_id     INT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS purchase_return_items (
    id               SERIAL PRIMARY KEY,
    return_id        INT NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
    purchase_item_id INT REFERENCES purchase_items(id) ON DELETE SET NULL,
    product_id       INT REFERENCES products(id) ON DELETE SET NULL,
    name             VARCHAR(150) NOT NULL,
    unit             VARCHAR(20) NOT NULL DEFAULT 'pc',
    qty              NUMERIC(12,3) NOT NULL CHECK (qty > 0),
    cost             NUMERIC(12,2) NOT NULL DEFAULT 0,
    line_total       NUMERIC(12,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS supply_categories (
    id          SERIAL PRIMARY KEY,
    name        VARCHAR(80) NOT NULL UNIQUE,
    description VARCHAR(255)
);
CREATE TABLE IF NOT EXISTS supplies (
    id            SERIAL PRIMARY KEY,
    name          VARCHAR(150) NOT NULL,
    category_id   INT REFERENCES supply_categories(id) ON DELETE SET NULL,
    supplier_id   INT REFERENCES suppliers(id) ON DELETE SET NULL,
    unit          VARCHAR(20) NOT NULL DEFAULT 'pc',
    qty           NUMERIC(12,3) NOT NULL DEFAULT 0,
    unit_cost     NUMERIC(12,2) NOT NULL DEFAULT 0,
    reorder_level NUMERIC(12,3) NOT NULL DEFAULT 0,
    notes         VARCHAR(255),
    active        BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS supply_movements (
    id          SERIAL PRIMARY KEY,
    supply_id   INT REFERENCES supplies(id) ON DELETE SET NULL,
    supply_name VARCHAR(150) NOT NULL,
    kind        VARCHAR(10) NOT NULL CHECK (kind IN ('received','issued')),
    qty         NUMERIC(12,3) NOT NULL CHECK (qty > 0),
    unit_cost   NUMERIC(12,2) NOT NULL DEFAULT 0,
    party       VARCHAR(120),            -- supplier name (received) or who it was issued to
    note        VARCHAR(255),
    user_id     INT REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_supply_mov ON supply_movements (created_at);
CREATE TABLE IF NOT EXISTS supply_requests (
    id           SERIAL PRIMARY KEY,
    supply_id    INT REFERENCES supplies(id) ON DELETE SET NULL,
    supply_name  VARCHAR(150) NOT NULL,
    qty          NUMERIC(12,3) NOT NULL CHECK (qty > 0),
    needed_by    DATE,
    reason       VARCHAR(255),
    status       VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','fulfilled')),
    requested_by INT REFERENCES users(id) ON DELETE SET NULL,
    decided_by   INT REFERENCES users(id) ON DELETE SET NULL,
    decision_note VARCHAR(255),
    created_at   TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMP NOT NULL DEFAULT NOW()
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'expenses' AND column_name = 'paid_amount') THEN
    ALTER TABLE expenses ADD COLUMN paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
    UPDATE expenses SET paid_amount = amount;      -- every expense recorded before this release was paid in full
  END IF;
END $$;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS status VARCHAR(12) NOT NULL DEFAULT 'approved';
ALTER TABLE expenses DROP CONSTRAINT IF EXISTS expenses_status_check;
ALTER TABLE expenses ADD CONSTRAINT expenses_status_check CHECK (status IN ('pending','approved','rejected'));
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payee VARCHAR(120);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS due_date DATE;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS decided_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS decided_at TIMESTAMP;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS decision_note VARCHAR(255);
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS recurring_id INT;
CREATE TABLE IF NOT EXISTS expense_payments (
    id         SERIAL PRIMARY KEY,
    expense_id INT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
    amount     NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    method     VARCHAR(20) NOT NULL DEFAULT 'cash',
    reference  VARCHAR(60),
    note       VARCHAR(255),
    paid_on    DATE NOT NULL DEFAULT CURRENT_DATE,
    user_id    INT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_exp_pay ON expense_payments (expense_id);
CREATE TABLE IF NOT EXISTS recurring_expenses (
    id             SERIAL PRIMARY KEY,
    category       VARCHAR(60) NOT NULL,
    description    VARCHAR(255) NOT NULL DEFAULT '',
    payee          VARCHAR(120),
    amount         NUMERIC(12,2) NOT NULL CHECK (amount > 0),
    payment_method VARCHAR(20) NOT NULL DEFAULT 'cash',
    frequency      VARCHAR(12) NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('daily','weekly','monthly','quarterly','yearly')),
    next_date      DATE NOT NULL DEFAULT CURRENT_DATE,
    end_date       DATE,
    active         BOOLEAN NOT NULL DEFAULT TRUE,
    last_run       DATE,
    user_id        INT REFERENCES users(id) ON DELETE SET NULL,
    created_at     TIMESTAMP NOT NULL DEFAULT NOW()
);
-- Release 10: admin activity history.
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

-- Release 11: repair legacy return headers missing their total.
ALTER TABLE sale_returns ADD COLUMN IF NOT EXISTS total NUMERIC(12,2);
UPDATE sale_returns r
SET total = COALESCE((
    SELECT SUM(i.line_total) FROM sale_return_items i WHERE i.return_id = r.id
), 0)
WHERE r.total IS NULL;
ALTER TABLE sale_returns ALTER COLUMN total SET DEFAULT 0;
ALTER TABLE sale_returns ALTER COLUMN total SET NOT NULL;
