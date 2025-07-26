const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const dotenv = require("dotenv");
const serverless = require("serverless-http");
dotenv.config();

const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const admin = require("firebase-admin");

if (!process.env.FB_SERVICE_KEY) {
  throw new Error("Missing FB_SERVICE_KEY env variable");
}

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

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
  });
}

const app = express();
app.use(cors());
app.use(express.json());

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

const verifyJWT = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).send("Unauthorized");

  const token = authHeader.split(" ")[1];
  jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
    if (err) return res.status(403).send("Forbidden");
    req.decoded = decoded;
    next();
  });
};

app.get("/", (req, res) => {
  res.send("✅ Food Sharing Server Running via Vercel!");
});

app.post("/jwt", async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).send("Unauthorized: No Firebase token");
  }

  const firebaseToken = authHeader.split(" ")[1];

  try {
    const decoded = await admin.auth().verifyIdToken(firebaseToken);
    const email = decoded.email;
    const token = jwt.sign({ email }, process.env.JWT_SECRET, {
      expiresIn: "1h",
    });
    res.send({ token });
  } catch (err) {
    console.error("Error verifying Firebase token in /jwt:", err.message);
    return res.status(403).send("Forbidden: Invalid Firebase token");
  }
});

app.post("/foods", verifyJWT, async (req, res) => {
  const { db } = await connectToDB();
  const food = req.body;
  food.status = "available";
  const result = await db.collection("Foods").insertOne(food);
  res.send(result);
});

app.get("/foods", async (req, res) => {
  const { db } = await connectToDB();
  const sort = req.query.sort || "asc";
  const search = req.query.search || "";
  const query = {
    status: "available",
    name: { $regex: search, $options: "i" },
  };
  const foods = await db
    .collection("Foods")
    .find(query)
    .sort({ expireDate: sort === "asc" ? 1 : -1 })
    .toArray();
  res.send(foods);
});

app.get("/foods/:id", async (req, res) => {
  const { db } = await connectToDB();
  const food = await db
    .collection("Foods")
    .findOne({ _id: new ObjectId(req.params.id) });
  res.send(food);
});

app.patch("/foods/:id", verifyJWT, async (req, res) => {
  const { db } = await connectToDB();
  const result = await db
    .collection("Foods")
    .updateOne({ _id: new ObjectId(req.params.id) }, { $set: req.body });
  res.send(result);
});

app.delete("/foods/:id", verifyJWT, async (req, res) => {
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
});

app.post("/my-requests", verifyJWT, async (req, res) => {
  try {
    const { db } = await connectToDB();
    const {
      foodId,
      requesterEmail,
      requesterName,
      requesterPhoto,
      additionalNotes,
      requestDate,
    } = req.body;

    // ✅ Fixed field check
    if (!foodId || !requesterEmail || !requesterName || !requestDate) {
      return res.status(400).send({ message: "Missing required fields" });
    }

    const food = await db
      .collection("Foods")
      .findOne({ _id: new ObjectId(foodId) });

    if (!food) {
      return res.status(404).send({ message: "Food not found" });
    }

    if (food.status !== "available") {
      return res.status(400).send({ message: "Food is not available" });
    }

    await db
      .collection("Foods")
      .updateOne(
        { _id: new ObjectId(foodId), status: "available" },
        { $set: { status: "requested" } }
      );

    const requestDoc = {
      foodId,
      foodName: food.name || "",
      foodImage: food.image || "",
      quantity: Number(food.quantity) || 0,
      donorName: food.donorName || "",
      donorEmail: food.donorEmail || "",
      pickupLocation: food.pickupLocation || "",
      expireDate: new Date(food.expireDate),
      requesterEmail,
      requesterName,
      requesterPhoto,
      additionalNotes: additionalNotes || food.additionalNotes || "",
      requestDate: new Date(requestDate),
    };

    const result = await db.collection("RequestFoods").insertOne(requestDoc);
    res.send({ insertedId: result.insertedId });
  } catch (err) {
    console.error("Error in /requests:", err.message);
    res.status(500).send({ message: "Internal server error" });
  }
});

app.delete("/my-requests/:id", verifyJWT, async (req, res) => {
  const { db } = await connectToDB();
  const requestId = req.params.id;

  const request = await db
    .collection("RequestFoods")
    .findOne({ _id: new ObjectId(requestId) });
  if (!request) return res.status(404).send({ message: "Request not found" });

  await db
    .collection("Foods")
    .updateOne(
      { _id: new ObjectId(request.foodId) },
      { $set: { status: "available" } }
    );

  const result = await db
    .collection("RequestFoods")
    .deleteOne({ _id: new ObjectId(requestId) });
  res.send(result);
});

app.get("/my-requests", verifyJWT, async (req, res) => {
  const { db } = await connectToDB();
  const email = req.decoded.email;
  console.log("Fetching requests for:", email);
  const requests = await db
    .collection("RequestFoods")
    .find({ requesterEmail: email })
    .toArray();
  res.send(requests);
});

app.get("/my-foods", verifyJWT, async (req, res) => {
  const { db } = await connectToDB();
  const email = req.decoded.email;
  const foods = await db
    .collection("Foods")
    .find({ donorEmail: email })
    .toArray();
  res.send(foods);
});

app.get("/secure", verifyJWT, (req, res) => {
  res.send(`Welcome ${req.decoded.email}, your JWT is valid.`);
});

process.on("unhandledRejection", (err) => {
  console.error("Unhandled Rejection:", err);
});

module.exports = app;
module.exports.handler = serverless(app);
