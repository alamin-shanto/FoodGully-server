const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const dotenv = require("dotenv");
const serverless = require("serverless-http");
dotenv.config();

const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const admin = require("firebase-admin");

// Check essential env vars
if (!process.env.FB_SERVICE_KEY) {
  throw new Error("Missing FB_SERVICE_KEY env variable");
}
if (!process.env.JWT_SECRET) {
  throw new Error("Missing JWT_SECRET env variable");
}
if (!process.env.MONGODB_URI) {
  throw new Error("Missing MONGODB_URI env variable");
}

// Decode Firebase service account key from base64
let serviceAccount;
try {
  const decoded = Buffer.from(process.env.FB_SERVICE_KEY, "base64").toString(
    "utf8"
  );
  serviceAccount = JSON.parse(decoded);
} catch (error) {
  console.error("Failed to decode FB_SERVICE_KEY:", error);
  throw new Error("Invalid Firebase service key");
}

// Initialize Firebase Admin only once
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

const app = express();
app.use(cors());
app.use(express.json());

// Cached MongoDB client for serverless reuse
let cachedClient = null;
let cachedDb = null;

async function connectToDB() {
  if (cachedClient && cachedDb) return { db: cachedDb };

  const client = new MongoClient(process.env.MONGODB_URI, {
    serverApi: {
      version: ServerApiVersion.v1,
      strict: true,
      deprecationErrors: true,
    },
  });

  await client.connect();
  const db = client.db("Foodgully");
  cachedClient = client;
  cachedDb = db;
  return { db };
}

// JWT middleware to protect private routes
const verifyJWT = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).send("Unauthorized");

  const token = authHeader.split(" ")[1];
  jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
    if (err) {
      console.error("JWT verification failed:", err.message);
      return res.status(403).send("Forbidden");
    }
    req.decoded = decoded;
    next();
  });
};

// Routes

app.get("/", (req, res) => {
  res.send("✅ Food Sharing Server Running via Vercel!");
});

// Secure route to exchange Firebase ID token for backend JWT
app.post("/jwt", async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).send("Unauthorized: No Firebase token");
  }

  const firebaseToken = authHeader.split(" ")[1];

  try {
    // Verify Firebase ID token
    const decodedFirebase = await admin.auth().verifyIdToken(firebaseToken);
    const email = decodedFirebase.email;

    // Sign backend JWT token valid for 1 hour
    const token = jwt.sign({ email }, process.env.JWT_SECRET, {
      expiresIn: "1h",
    });

    res.send({ token });
  } catch (err) {
    console.error("Error verifying Firebase token in /jwt:", err);
    res.status(500).send("Internal Server Error");
  }
});

// Add food (private)
app.post("/foods", verifyJWT, async (req, res) => {
  try {
    const { db } = await connectToDB();
    const food = req.body;
    food.status = "available";
    const result = await db.collection("Foods").insertOne(food);
    res.send(result);
  } catch (error) {
    console.error("Error in POST /foods:", error);
    res.status(500).send("Internal Server Error");
  }
});

// Get all available foods
app.get("/foods", async (req, res) => {
  try {
    const { db } = await connectToDB();
    const sort = req.query.sort || "asc";
    const search = req.query.search || "";
    const query = {
      status: { $in: ["available", "requested"] },
      name: { $regex: search, $options: "i" },
    };
    const foods = await db
      .collection("Foods")
      .find(query)
      .sort({ expireDate: sort === "asc" ? 1 : -1 })
      .toArray();
    res.send(foods);
  } catch (error) {
    console.error("Error in GET /foods:", error);
    res.status(500).send("Internal Server Error");
  }
});

// Get single food by ID
app.get("/foods/:id", async (req, res) => {
  try {
    const { db } = await connectToDB();
    const food = await db
      .collection("Foods")
      .findOne({ _id: new ObjectId(req.params.id) });
    res.send(food);
  } catch (error) {
    console.error("Error in GET /foods/:id:", error);
    res.status(500).send("Internal Server Error");
  }
});

// Update food (private)
app.patch("/foods/:id", verifyJWT, async (req, res) => {
  try {
    const { db } = await connectToDB();
    const result = await db
      .collection("Foods")
      .updateOne({ _id: new ObjectId(req.params.id) }, { $set: req.body });
    res.send(result);
  } catch (error) {
    console.error("Error in PATCH /foods/:id:", error);
    res.status(500).send("Internal Server Error");
  }
});

// Delete food (private)
app.delete("/foods/:id", verifyJWT, async (req, res) => {
  try {
    const { db } = await connectToDB();
    const food = await db
      .collection("Foods")
      .findOne({ _id: new ObjectId(req.params.id) });

    if (!food) return res.status(404).send({ message: "Food not found" });
    if (!food.deletable)
      return res.status(403).send({ message: "This food cannot be deleted" });

    const result = await db
      .collection("Foods")
      .deleteOne({ _id: new ObjectId(req.params.id) });
    res.send(result);
  } catch (error) {
    console.error("Error in DELETE /foods/:id:", error);
    res.status(500).send("Internal Server Error");
  }
});

// Request food (private)
app.post("/requests", verifyJWT, async (req, res) => {
  try {
    const { db } = await connectToDB();
    const request = req.body;
    const foodId = request.foodId;

    await db
      .collection("Foods")
      .updateOne(
        { _id: new ObjectId(foodId) },
        { $set: { status: "requested" } }
      );

    const result = await db.collection("RequestFoods").insertOne(request);
    res.send(result);
  } catch (error) {
    console.error("Error in POST /requests:", error);
    res.status(500).send("Internal Server Error");
  }
});

// Get my requests (private)
app.get("/my-requests", verifyJWT, async (req, res) => {
  try {
    const { db } = await connectToDB();
    const email = req.decoded.email;
    const requests = await db
      .collection("RequestFoods")
      .find({ requesterEmail: email })
      .toArray();
    res.send(requests);
  } catch (error) {
    console.error("Error in GET /my-requests:", error);
    res.status(500).send("Internal Server Error");
  }
});

// Get my foods (private)
app.get("/my-foods", verifyJWT, async (req, res) => {
  try {
    const { db } = await connectToDB();
    const email = req.decoded.email;
    const foods = await db
      .collection("Foods")
      .find({ donorEmail: email })
      .toArray();
    res.send(foods);
  } catch (error) {
    console.error("Error in GET /my-foods:", error);
    res.status(500).send("Internal Server Error");
  }
});

// Test secure route
app.get("/secure", verifyJWT, (req, res) => {
  res.send(`Welcome ${req.decoded.email}, your JWT is valid.`);
});

process.on("unhandledRejection", (err) => {
  console.error("Unhandled Rejection:", err);
});

// Export for Vercel serverless deployment
module.exports = app;
module.exports.handler = serverless(app);
