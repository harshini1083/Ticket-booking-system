import { useEffect, useState } from "react";
import { Link, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { api, SOCKET_URL } from "./api";
import { io } from "socket.io-client";

type User = { id: string; name: string; email: string; role: string };
type EventItem = { id: string; title: string; type: string; date: string; venue: { name: string }; categoryPrices: any[] };
type Seat = { id: string; row: string; number: number; category: string; categoryId: string; status: "AVAILABLE"|"HELD"|"BOOKED" };

function Header({ user, setUser }: { user: User|null; setUser: (u: User|null)=>void }) {
  const navigate = useNavigate();
  return <header>
    <Link to="/" className="brand">🎟 TicketFlow</Link>
    <nav>
      <Link to="/">Events</Link>
      {user && <Link to="/bookings">My Bookings</Link>}
      {user?.role === "ORGANISER" && <Link to="/organiser">Organiser</Link>}
      {user?.role === "ADMIN" && <span>Admin</span>}
      {user ? <button onClick={() => { localStorage.clear(); setUser(null); navigate("/"); }}>Logout</button> : <><Link to="/login">Login</Link><Link to="/register">Register</Link></>}
    </nav>
  </header>
}

function Login({ setUser }: { setUser: (u: User)=>void }) {
  const [email, setEmail] = useState("customer@example.com");
  const [password, setPassword] = useState("Customer@123");
  const [error, setError] = useState("");
  const navigate = useNavigate();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const { data } = await api.post("/auth/login", { email, password });
      localStorage.setItem("token", data.token);
      setUser(data.user);
      navigate("/");
    } catch (err: any) { setError(err.response?.data?.error || "Login failed"); }
  }

  return <main className="narrow"><h1>Login</h1><form onSubmit={submit} className="card form">
    <label>Email<input value={email} onChange={e=>setEmail(e.target.value)} /></label>
    <label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} /></label>
    {error && <p className="error">{error}</p>}
    <button className="primary">Login</button>
    <small>Demo customer: customer@example.com / Customer@123</small>
  </form></main>
}


function Register({ setUser }: { setUser: (u: User)=>void }) {
  const [name,setName]=useState(""); const [email,setEmail]=useState(""); const [password,setPassword]=useState("");
  const [error,setError]=useState(""); const navigate=useNavigate();
  async function submit(e:React.FormEvent){e.preventDefault();try{const r=await api.post("/auth/register",{name,email,password});localStorage.setItem("token",r.data.token);setUser(r.data.user);navigate("/");}catch(e:any){setError(e.response?.data?.error||"Registration failed")}}
  return <main className="narrow"><h1>Create account</h1><form onSubmit={submit} className="card form">
    <label>Name<input value={name} onChange={e=>setName(e.target.value)} required/></label>
    <label>Email<input type="email" value={email} onChange={e=>setEmail(e.target.value)} required/></label>
    <label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} minLength={8} required/></label>
    {error&&<p className="error">{error}</p>}<button className="primary">Register</button>
  </form></main>
}

function Events() {
  const [events, setEvents] = useState<EventItem[]>([]);
  const [q, setQ] = useState("");
  useEffect(() => { api.get("/events").then(r=>setEvents(r.data)); }, []);
  const filtered = events.filter(e => e.title.toLowerCase().includes(q.toLowerCase()));
  return <main><section className="hero"><div><p className="eyebrow">MOVIES & CONCERTS</p><h1>Book your next experience.</h1><p>Choose seats visually, hold them securely, and get a QR ticket instantly.</p></div></section>
    <div className="toolbar"><input placeholder="Search events..." value={q} onChange={e=>setQ(e.target.value)} /></div>
    <div className="grid">{filtered.map(e=><Link className="event card" to={`/events/${e.id}`} key={e.id}>
      <span className="pill">{e.type}</span><h2>{e.title}</h2><p>{new Date(e.date).toLocaleString()}</p><p>{e.venue.name}</p>
      <strong>From ₹{Math.min(...e.categoryPrices.map((p:any)=>Number(p.price)))}</strong>
    </Link>)}</div>
  </main>
}

function EventDetails() {
  const { id } = useParams();
  const [event, setEvent] = useState<EventItem|null>(null);
  const [seats, setSeats] = useState<Seat[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [hold, setHold] = useState<{token:string, expiresAt:string}|null>(null);
  const [message, setMessage] = useState("");
  const [waitCategory, setWaitCategory] = useState("");
  const navigate = useNavigate();

  async function load() {
    const [e,s] = await Promise.all([api.get(`/events/${id}`), api.get(`/events/${id}/seats`)]);
    setEvent(e.data); setSeats(s.data);
  }

  useEffect(() => {
    load();
    const socket = io(SOCKET_URL);
    socket.emit("event:join", id);
    socket.on("seats:updated", (payload) => {
      setSeats(prev => prev.map(s => payload.seatIds.includes(s.id) ? {...s, status: payload.status} : s));
    });
    return () => { socket.emit("event:leave", id); socket.disconnect(); };
  }, [id]);

  function toggle(seat: Seat) {
    if (seat.status !== "AVAILABLE" || hold) return;
    setSelected(x => x.includes(seat.id) ? x.filter(id=>id!==seat.id) : [...x, seat.id]);
  }

  async function createHold() {
    if (!selected.length) return;
    try {
      const { data } = await api.post(`/events/${id}/holds`, { eventSeatIds: selected });
      setHold(data);
      setSeats(prev => prev.map(s => selected.includes(s.id) ? {...s, status:"HELD"} : s));
    } catch (e:any) { setMessage(e.response?.data?.error || "Unable to hold seats"); await load(); }
  }

  async function checkout() {
    if (!hold) return;
    try {
      const { data } = await api.post("/bookings", { eventId:id, holdToken:hold.holdToken });
      navigate("/bookings", { state: { message: `Booking confirmed: ${data.reference}` }});
    } catch (e:any) { setMessage(e.response?.data?.error || "Booking failed"); }
  }

  if (!event) return <main>Loading...</main>;
  const rows = [...new Set(seats.map(s=>s.row))];
  const categoryIds = [...new Map(seats.map(s=>[s.categoryId, s.category])).entries()];
  const availableByCategory = new Map(categoryIds.map(([cid]) => [cid, seats.filter(s=>s.categoryId===cid && s.status==="AVAILABLE").length]));
const soldOutCategories = categoryIds.filter(([cid]) =>
    seats
      .filter(s => s.categoryId === cid)
      .every(s => s.status === "BOOKED" || s.status === "HELD")
  );
  async function joinWaitlist(){
    if(!waitCategory) return;
    try { await api.post(`/events/${id}/waitlist`, {categoryId:waitCategory}); setMessage("You joined the waitlist for this category."); }
    catch(e:any){ setMessage(e.response?.data?.error || "Could not join waitlist"); }
  }

  return <main><div className="event-head"><div><p className="eyebrow">{event.type}</p><h1>{event.title}</h1><p>{new Date(event.date).toLocaleString()} · {event.venue.name}</p></div></div>
    <div className="booking-layout">
      <section className="card seat-panel"><div className="screen">SCREEN</div>
        {rows.map(row=><div className="seat-row" key={row}><span className="row-label">{row}</span>{seats.filter(s=>s.row===row).map(s=><button key={s.id} title={`${s.row}${s.number} · ${s.category}`} className={`seat ${s.status.toLowerCase()} ${selected.includes(s.id)?"selected":""}`} onClick={()=>toggle(s)}>{s.number}</button>)}</div>)}
        <div className="legend"><span>🟢 Available</span><span>🟡 Held</span><span>🔴 Booked</span><span>🔵 Selected</span></div>
      </section>
      <aside className="card summary"><h2>Your seats</h2>{selected.length ? <ul>{selected.map(s=>{const seat=seats.find(x=>x.id===s)!; return <li key={s}>{seat.row}{seat.number} · {seat.category}</li>})}</ul> : <p>Select seats to begin.</p>}
        {!hold ? <button className="primary" disabled={!selected.length} onClick={createHold}>Hold seats for 10 minutes</button> :
        <><p className="success">Seats held until {new Date(hold.expiresAt).toLocaleTimeString()}</p><button className="primary" onClick={checkout}>Confirm booking</button></>}
        {message && <p className={message.includes("joined") ? "success" : "error"}>{message}</p>}
        {soldOutCategories.length > 0 && (
          <div className="waitlist-box">
            <h3>Sold out?</h3>
            <p>Join a category waitlist and receive the next released seat.</p>
            <select
              value={waitCategory}
              onChange={e => setWaitCategory(e.target.value)}
            >
              <option value="">Choose category</option>
              {soldOutCategories.map(([cid, name]) => (
                <option value={cid} key={cid}>{name}</option>
              ))}
            </select>
            <button onClick={joinWaitlist} className="primary">
              Join waitlist
            </button>
          </div>
        )}
        </aside>
    </div>
  </main>
}

function Bookings() {
  const [bookings, setBookings] = useState<any[]>([]);
  const [message, setMessage] = useState("");
  async function load(){ const r=await api.get("/bookings/me"); setBookings(r.data); }
  useEffect(()=>{load()},[]);
  async function cancel(id:string){ await api.post(`/bookings/${id}/cancel`); setMessage("Booking cancelled. If applicable, the next waitlist customer has been notified."); load(); }
  return <main><h1>My bookings</h1>{message && <p className="success">{message}</p>}<div className="grid">{bookings.map(b=><div className="card booking" key={b.id}><span className={`pill ${b.status.toLowerCase()}`}>{b.status}</span><h2>{b.event.title}</h2><p>{new Date(b.event.date).toLocaleString()}</p><p>Reference: <strong>{b.reference}</strong></p><p>Seats: {b.seats.map((s:any)=>`${s.eventSeat.seat.row}${s.eventSeat.seat.number}`).join(", ")}</p><p>Total: ₹{Number(b.totalAmount).toFixed(2)}</p>{b.status==="CONFIRMED"&&<button onClick={()=>cancel(b.id)}>Cancel booking</button>}</div>)}</div></main>
}


function OrganiserDashboard() {
  const [events,setEvents]=useState<EventItem[]>([]);
  const [summary,setSummary]=useState<any>();
  const [selected,setSelected]=useState("");
  useEffect(()=>{api.get("/events").then(r=>setEvents(r.data));},[]);
  async function show(id:string){setSelected(id);const r=await api.get(`/organiser/events/${id}/summary`);setSummary(r.data);}
  return <main><h1>Organiser dashboard</h1><p>Booking and revenue summary for your events.</p><div className="grid">{events.map(e=><div className="card" key={e.id}><h2>{e.title}</h2><p>{new Date(e.date).toLocaleString()}</p><button onClick={()=>show(e.id)}>View summary</button></div>)}</div>{summary&&<div className="card summary-card"><h2>{summary.title}</h2><div className="stats"><strong>{summary.confirmedBookings}<small>confirmed</small></strong><strong>{summary.cancelledBookings}<small>cancelled</small></strong><strong>₹{Number(summary.revenue).toFixed(2)}<small>revenue</small></strong></div></div>}</main>
}

function Offer({ user }: { user: User|null }) {
  const { token } = useParams();
  const [offer,setOffer]=useState<any>();
  const [message,setMessage]=useState("");
  useEffect(()=>{ if(user) api.get(`/waitlist/offers/${token}`).then(r=>setOffer(r.data)).catch(e=>setMessage(e.response?.data?.error||"Invalid offer")); },[user,token]);
  async function accept(){ try { const r=await api.post(`/waitlist/offers/${token}/accept`); setMessage(`Booked successfully: ${r.data.reference}`); } catch(e:any){setMessage(e.response?.data?.error||"Offer failed")} }
  return <main className="narrow"><div className="card"><h1>Waitlist offer</h1>{offer?<><p>Seat: {offer.eventSeat.seat.row}{offer.eventSeat.seat.number}</p><p>Category: {offer.eventSeat.seat.category.name}</p><p>Expires: {new Date(offer.expiresAt).toLocaleString()}</p><button className="primary" onClick={accept}>Accept and book</button></>:<p>{message || "Loading..."}</p>}{message&&<p className="success">{message}</p>}</div></main>
}

export default function App(){
  const [user,setUser]=useState<User|null>(null);
  useEffect(()=>{ if(localStorage.getItem("token")) api.get("/auth/me").then(r=>setUser(r.data)).catch(()=>localStorage.clear()); },[]);
  return <><Header user={user} setUser={setUser}/><Routes>
    <Route path="/" element={<Events/>}/>
    <Route path="/login" element={<Login setUser={setUser}/>}/>
    <Route path="/register" element={<Register setUser={setUser}/>}/>
    <Route path="/events/:id" element={user?<EventDetails/>:<Login setUser={setUser}/>}/>
    <Route path="/bookings" element={user?<Bookings/>:<Login setUser={setUser}/>}/>
    <Route path="/organiser" element={user?.role==="ORGANISER"?<OrganiserDashboard/>:<Login setUser={setUser}/>}/>
    <Route path="/waitlist-offer/:token" element={<Offer user={user}/>}/>
  </Routes></>
}