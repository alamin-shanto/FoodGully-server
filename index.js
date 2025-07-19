const express = require("express");
const cors = require("cors");
const jwt = require("jsonwebtoken");
const dotenv = require("dotenv");
dotenv.config();

const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");

const admin = require("firebase-admin");

const decoded = Buffer.from(process.env.FB_SERVICE_KEY, "base64").toString(
  "utf8"
);
const serviceAccount = JSON.parse(decoded);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// MongoDB Connection
const client = new MongoClient(process.env.MONGODB_URI, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

// Firebase Token Verification Middleware
const verifyFirebaseToken = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized: No token provided" });
  }

  const idToken = authHeader.split(" ")[1];

  try {
    const decodedToken = await admin.auth().verifyIdToken(idToken);
    req.firebaseUser = decodedToken;
    next();
  } catch (error) {
    return res.status(401).json({ message: "Unauthorized: Invalid token" });
  }
};

// JWT Middleware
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

let requestCollection;
let foodCollection;

async function run() {
  try {
    await client.connect();
    const db = client.db("Foodgully");
    foodCollection = db.collection("Foods");
    requestCollection = db.collection("RequestFoods");
    console.log("Connected to MongoDB");

    // JWT Token Endpoint
    app.post("/jwt", (req, res) => {
      const user = req.body; // expects { email }
      const token = jwt.sign(user, process.env.JWT_SECRET, { expiresIn: "1h" });
      res.send({ token });
    });

    // Add food (private)
    app.post("/foods", verifyJWT, async (req, res) => {
      const food = req.body;
      food.status = "available";
      const result = await foodCollection.insertOne(food);
      res.send(result);
    });

    // Get all available foods (with optional sort/search)
    app.get("/foods", async (req, res) => {
      const sort = req.query.sort || "asc";
      const search = req.query.search || "";
      const query = {
        status: "available",
        name: { $regex: search, $options: "i" },
      };
      const cursor = foodCollection
        .find(query)
        .sort({ expireDate: sort === "asc" ? 1 : -1 });
      const foods = await cursor.toArray();
      res.send(foods);
    });

    // Get single food by id
    app.get("/foods/:id", async (req, res) => {
      const id = req.params.id;
      const food = await foodCollection.findOne({ _id: new ObjectId(id) });
      res.send(food);
    });

    // Update food (private)
    app.patch("/foods/:id", verifyJWT, async (req, res) => {
      const id = req.params.id;
      const updatedData = req.body;
      const result = await foodCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: updatedData }
      );
      res.send(result);
    });

    // Delete food (private)
    app.delete("/foods/:id", verifyJWT, async (req, res) => {
      const id = req.params.id;
      const food = await foodCollection.findOne({ _id: new ObjectId(id) });

      if (!food) {
        return res.status(404).send({ message: "Food not found" });
      }

      if (!food.deletable) {
        return res.status(403).send({ message: "This food cannot be deleted" });
      }

      const result = await foodCollection.deleteOne({ _id: new ObjectId(id) });
      res.send(result);
    });

    // Request food (private)
    app.post("/requests", verifyJWT, async (req, res) => {
      const request = req.body;
      const foodId = request.foodId;

      await foodCollection.updateOne(
        { _id: new ObjectId(foodId) },
        { $set: { status: "requested" } }
      );

      const result = await requestCollection.insertOne(request);
      res.send(result);
    });

    // My requests (private)
    app.get("/my-requests", verifyJWT, async (req, res) => {
      const email = req.decoded.email;
      const requests = await requestCollection
        .find({ requesterEmail: email })
        .toArray();
      res.send(requests);
    });

    // Manage my foods (private)
    app.get("/my-foods", verifyJWT, async (req, res) => {
      const email = req.decoded.email;
      const foods = await foodCollection.find({ donorEmail: email }).toArray();
      res.send(foods);
    });

    // Test JWT-secure route
    app.get("/secure", verifyJWT, async (req, res) => {
      res.send(`Welcome ${req.decoded.email}, your JWT is valid.`);
    });
  } catch (error) {
    console.error("Error connecting to MongoDB:", error);
  }
}

app.listen(PORT, () => {
  console.log(`server is running on port ${PORT}`);
});

app.get("/", (req, res) => {
  res.send("Food Sharing Server Running");
});

run().catch(console.dir);
